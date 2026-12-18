// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
use crate::layout::{self, Hit, Layout, Metrics, Rect};
use crate::proto::{self, Request};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows_sys::Win32::System::SystemInformation::GetTickCount64;
use windows_sys::Win32::UI::Controls::SetScrollInfo;
use windows_sys::Win32::UI::HiDpi::{
    GetDpiForWindow, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    ReleaseCapture, SetCapture, VK_ESCAPE, VK_RETURN,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const TIMER_TIMEOUT: usize = 1;

struct Palette {
    bg: COLORREF,
    text: COLORREF,
    text2: COLORREF,
    mint_soft: COLORREF,
    mint_deep: COLORREF,
    primary: COLORREF,
    on_primary: COLORREF,
    line: COLORREF,
    list_bg: COLORREF,
    tints: [(COLORREF, COLORREF); 4],
}

const fn rgb(hex: u32) -> COLORREF {
    ((hex & 0xff) << 16) | (hex & 0xff00) | ((hex >> 16) & 0xff)
}

const LIGHT: Palette = Palette {
    bg: rgb(0xFDFEFD),
    text: rgb(0x49484B),
    text2: rgb(0x636266),
    mint_soft: rgb(0xDDEEE5),
    mint_deep: rgb(0x2A6A52),
    primary: rgb(0x2E7660),
    on_primary: rgb(0xFDFEFD),
    line: rgb(0xD3E5DB),
    list_bg: rgb(0xEBF5F0),
    tints: [
        (rgb(0xF9C7A2), rgb(0x49484B)),
        (rgb(0xF6DFA8), rgb(0x49484B)),
        (rgb(0xF3CFC6), rgb(0x49484B)),
        (rgb(0xE6E0D3), rgb(0x49484B)),
    ],
};
const DARK: Palette = Palette {
    bg: rgb(0x262928),
    text: rgb(0xEEF4F0),
    text2: rgb(0xAEB6B2),
    mint_soft: rgb(0x2A3A33),
    mint_deep: rgb(0xB6D9C8),
    primary: rgb(0xB6D9C8),
    on_primary: rgb(0x2E2D30),
    line: rgb(0x3B4240),
    list_bg: rgb(0x28322E),
    tints: [
        (rgb(0x7A5438), rgb(0xFFF6EE)),
        (rgb(0x6F5E2C), rgb(0xFFF6EE)),
        (rgb(0x6E4A42), rgb(0xFFF6EE)),
        (rgb(0x4B4A44), rgb(0xFFF6EE)),
    ],
};

struct Fonts {
    title: HFONT,
    name: HFONT,
    sub: HFONT,
    note: HFONT,
    button: HFONT,
    avatar: HFONT,
    logo: HFONT,
}

struct State {
    req: Request,
    rendered: Vec<String>,
    lay: Layout,
    scale: f64,
    pal: &'static Palette,
    fonts: Fonts,
    main: HWND,
    list: HWND,
    scroll: i32,
    pressed: Hit,
    settled_at: u64,
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn to_rect(r: Rect) -> RECT {
    RECT {
        left: r.l,
        top: r.t,
        right: r.r,
        bottom: r.b,
    }
}

fn finish(allow: bool) -> ! {
    let line = STATE.with(|c| match c.try_borrow() {
        Ok(g) => match g.as_ref() {
            Some(s) => proto::decision(&s.req, allow, &s.rendered),
            None => proto::refusal(),
        },
        Err(_) => proto::refusal(),
    });
    crate::emit(&line);
    std::process::exit(0)
}

fn dark_mode() -> bool {
    match std::env::var("BAOBOO_HELPER_APPEARANCE").as_deref() {
        Ok("dark") => return true,
        Ok("light") => return false,
        _ => {}
    }
    let mut value: u32 = 1;
    let mut size = std::mem::size_of::<u32>() as u32;
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize").as_ptr(),
            wide("AppsUseLightTheme").as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut value as *mut u32).cast(),
            &mut size,
        )
    };
    rc == 0 && value == 0
}

unsafe fn make_font(px: i32, weight: i32) -> HFONT {
    CreateFontW(
        -px,
        0,
        0,
        0,
        weight,
        0,
        0,
        0,
        DEFAULT_CHARSET as _,
        OUT_DEFAULT_PRECIS as _,
        CLIP_DEFAULT_PRECIS as _,
        CLEARTYPE_QUALITY as _,
        (DEFAULT_PITCH | FF_DONTCARE) as _,
        wide("Segoe UI").as_ptr(),
    )
}

unsafe fn text_width(hdc: HDC, font: HFONT, s: &str) -> i32 {
    let old = SelectObject(hdc, font);
    let w = wide(s);
    let mut size = SIZE { cx: 0, cy: 0 };
    GetTextExtentPoint32W(hdc, w.as_ptr(), (w.len() - 1) as i32, &mut size);
    SelectObject(hdc, old);
    size.cx
}

unsafe fn wrapped_height(hdc: HDC, font: HFONT, s: &str, width: i32, max_lines: i32) -> i32 {
    let old = SelectObject(hdc, font);
    let mut tm: TEXTMETRICW = std::mem::zeroed();
    GetTextMetricsW(hdc, &mut tm);
    let mut r = RECT {
        left: 0,
        top: 0,
        right: width,
        bottom: 0,
    };
    let w = wide(s);
    DrawTextW(
        hdc,
        w.as_ptr(),
        -1,
        &mut r,
        DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX | DT_EDITCONTROL,
    );
    SelectObject(hdc, old);
    (r.bottom - r.top).clamp(tm.tmHeight, tm.tmHeight * max_lines)
}

unsafe fn fill_round(hdc: HDC, r: Rect, radius: i32, fill: COLORREF, ring: Option<COLORREF>) {
    let brush = CreateSolidBrush(fill);
    let pen = match ring {
        Some(c) => CreatePen(PS_SOLID as _, 2, c),
        None => CreatePen(PS_SOLID as _, 1, fill),
    };
    let ob = SelectObject(hdc, brush);
    let op = SelectObject(hdc, pen);
    RoundRect(hdc, r.l, r.t, r.r, r.b, radius * 2, radius * 2);
    SelectObject(hdc, ob);
    SelectObject(hdc, op);
    DeleteObject(brush);
    DeleteObject(pen);
}

unsafe fn draw_text(hdc: HDC, s: &str, r: Rect, font: HFONT, color: COLORREF, format: u32) {
    let old = SelectObject(hdc, font);
    SetTextColor(hdc, color);
    SetBkMode(hdc, TRANSPARENT as _);
    let mut rc = to_rect(r);
    let w = wide(s);
    DrawTextW(hdc, w.as_ptr(), -1, &mut rc, format | DT_NOPREFIX);
    SelectObject(hdc, old);
}

unsafe fn paint_main(hwnd: HWND, s: &State) {
    let mut ps: PAINTSTRUCT = std::mem::zeroed();
    let hdc = BeginPaint(hwnd, &mut ps);
    let p = s.pal;
    let px = |v: f64| (v * s.scale).round() as i32;
    let all = Rect {
        l: 0,
        t: 0,
        r: s.lay.w,
        b: s.lay.h,
    };
    let border = CreateSolidBrush(p.line);
    let bg = CreateSolidBrush(p.bg);
    FillRect(hdc, &to_rect(all), border);
    FillRect(
        hdc,
        &to_rect(Rect {
            l: 1,
            t: 1,
            r: all.r - 1,
            b: all.b - 1,
        }),
        bg,
    );
    DeleteObject(border);
    DeleteObject(bg);

    fill_round(hdc, s.lay.logo, px(12.0), rgb(0xB6D9C8), None);
    draw_text(
        hdc,
        "B",
        s.lay.logo,
        s.fonts.logo,
        rgb(0x2A6A52),
        DT_CENTER | DT_VCENTER | DT_SINGLELINE,
    );
    draw_text(
        hdc,
        &s.req.question,
        s.lay.question,
        s.fonts.title,
        p.text,
        DT_WORDBREAK | DT_EDITCONTROL | DT_END_ELLIPSIS,
    );
    fill_round(hdc, s.lay.list_box, px(16.0), p.list_bg, None);
    draw_text(
        hdc,
        &s.req.note,
        s.lay.note,
        s.fonts.note,
        p.text2,
        DT_WORDBREAK | DT_EDITCONTROL | DT_END_ELLIPSIS,
    );

    let center = DT_CENTER | DT_VCENTER | DT_SINGLELINE;
    fill_round(hdc, s.lay.not_now, s.lay.not_now.h() / 2, p.mint_soft, None);
    draw_text(
        hdc,
        "Not now",
        s.lay.not_now,
        s.fonts.button,
        p.mint_deep,
        center,
    );
    fill_round(hdc, s.lay.allow, s.lay.allow.h() / 2, p.primary, None);
    draw_text(
        hdc,
        &proto::allow_title(s.req.items.len()),
        s.lay.allow,
        s.fonts.button,
        p.on_primary,
        center,
    );
    EndPaint(hwnd, &ps);
}

unsafe fn paint_list(hwnd: HWND, s: &State) {
    let mut ps: PAINTSTRUCT = std::mem::zeroed();
    let hdc = BeginPaint(hwnd, &mut ps);
    let p = s.pal;
    let px = |v: f64| (v * s.scale).round() as i32;
    let mut client: RECT = std::mem::zeroed();
    GetClientRect(hwnd, &mut client);
    let bg = CreateSolidBrush(p.list_bg);
    FillRect(hdc, &client, bg);
    DeleteObject(bg);
    let (row_h, av) = (s.lay.row_h, px(32.0));
    for (i, it) in s.req.items.iter().enumerate() {
        let top = s.lay.row_top(i) - s.scroll;
        if top + row_h <= 0 || top >= client.bottom {
            continue;
        }
        let a = Rect {
            l: 0,
            t: top + (row_h - av) / 2,
            r: av,
            b: top + (row_h - av) / 2 + av,
        };
        let letter = proto::initial(&it.name);
        let center = DT_CENTER | DT_VCENTER | DT_SINGLELINE;
        if proto::is_ai(it) {
            fill_round(hdc, a, px(10.0), p.mint_soft, Some(p.mint_deep));
            draw_text(hdc, &letter, a, s.fonts.avatar, p.mint_deep, center);
        } else {
            let (fill, ink) = p.tints[proto::tint_index(&it.name)];
            fill_round(hdc, a, av / 2, fill, None);
            draw_text(hdc, &letter, a, s.fonts.avatar, ink, center);
        }
        let text_l = av + px(10.0);
        let half = row_h / 2;
        let line = DT_SINGLELINE | DT_END_ELLIPSIS | DT_LEFT;
        let name = Rect {
            l: text_l,
            t: top,
            r: client.right,
            b: top + half + px(1.0),
        };
        draw_text(hdc, &it.name, name, s.fonts.name, p.text, line | DT_BOTTOM);
        let sub = Rect {
            l: text_l,
            t: top + half + px(1.0),
            r: client.right,
            b: top + row_h,
        };
        draw_text(
            hdc,
            &proto::subtitle(it),
            sub,
            s.fonts.sub,
            p.text2,
            line | DT_TOP,
        );
    }
    EndPaint(hwnd, &ps);
}

unsafe fn scroll_to(pos: i32) {
    let target = STATE.with(|c| {
        let mut g = c.try_borrow_mut().ok()?;
        let s = g.as_mut()?;
        let pos = pos.clamp(0, s.lay.max_scroll());
        if !s.lay.scrolls || pos == s.scroll {
            return None;
        }
        s.scroll = pos;
        Some((s.list, pos))
    });
    if let Some((list, pos)) = target {
        let si = SCROLLINFO {
            cbSize: std::mem::size_of::<SCROLLINFO>() as u32,
            fMask: SIF_POS,
            nMin: 0,
            nMax: 0,
            nPage: 0,
            nPos: pos,
            nTrackPos: 0,
        };
        SetScrollInfo(list, SB_VERT, &si, 1);
        InvalidateRect(list, null(), 0);
    }
}

fn current_scroll() -> (i32, i32, i32) {
    STATE.with(|c| match c.try_borrow() {
        Ok(g) => g
            .as_ref()
            .map(|s| (s.scroll, s.lay.row_h + s.lay.row_gap, s.lay.list.h()))
            .unwrap_or((0, 1, 1)),
        Err(_) => (0, 1, 1),
    })
}

unsafe fn on_wheel(wparam: WPARAM) {
    let delta = ((wparam >> 16) & 0xffff) as u16 as i16 as i32;
    let (pos, row, _) = current_scroll();
    scroll_to(pos - delta * row / WHEEL_DELTA as i32);
}

unsafe extern "system" fn list_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_PAINT => {
            let painted = STATE.with(|c| match c.try_borrow() {
                Ok(g) => match g.as_ref() {
                    Some(s) => {
                        paint_list(hwnd, s);
                        true
                    }
                    None => false,
                },
                Err(_) => false,
            });
            if painted {
                return 0;
            }
        }
        WM_ERASEBKGND => return 1,
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as LRESULT,
        WM_MOUSEWHEEL => {
            on_wheel(wparam);
            return 0;
        }
        WM_VSCROLL => {
            let (pos, row, page) = current_scroll();
            let to = match (wparam & 0xffff) as i32 {
                SB_LINEUP => pos - row,
                SB_LINEDOWN => pos + row,
                SB_PAGEUP => pos - page,
                SB_PAGEDOWN => pos + page,
                SB_TOP => 0,
                SB_BOTTOM => i32::MAX,
                SB_THUMBTRACK | SB_THUMBPOSITION => {
                    let mut si: SCROLLINFO = std::mem::zeroed();
                    si.cbSize = std::mem::size_of::<SCROLLINFO>() as u32;
                    si.fMask = SIF_TRACKPOS;
                    GetScrollInfo(hwnd, SB_VERT, &mut si);
                    si.nTrackPos
                }
                _ => pos,
            };
            scroll_to(to);
            return 0;
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn point(lparam: LPARAM) -> (i32, i32) {
    (
        (lparam & 0xffff) as u16 as i16 as i32,
        ((lparam >> 16) & 0xffff) as u16 as i16 as i32,
    )
}

unsafe extern "system" fn main_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_PAINT => {
            let painted = STATE.with(|c| match c.try_borrow() {
                Ok(g) => match g.as_ref() {
                    Some(s) => {
                        paint_main(hwnd, s);
                        true
                    }
                    None => false,
                },
                Err(_) => false,
            });
            if painted {
                return 0;
            }
        }
        WM_ERASEBKGND => return 1,
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as LRESULT,
        WM_NCHITTEST => {
            let mut pt = POINT {
                x: point(lparam).0,
                y: point(lparam).1,
            };
            ScreenToClient(hwnd, &mut pt);
            let hit = STATE.with(|c| match c.try_borrow() {
                Ok(g) => g
                    .as_ref()
                    .map(|s| s.lay.hit(pt.x, pt.y))
                    .unwrap_or(Hit::None),
                Err(_) => Hit::None,
            });
            return if hit == Hit::None {
                HTCAPTION as LRESULT
            } else {
                HTCLIENT as LRESULT
            };
        }
        WM_MOVE | WM_SIZE | WM_DISPLAYCHANGE => {
            STATE.with(|c| {
                if let Ok(mut g) = c.try_borrow_mut() {
                    if let Some(s) = g.as_mut() {
                        s.settled_at = GetTickCount64();
                    }
                }
            });
        }
        WM_LBUTTONDOWN => {
            let (x, y) = point(lparam);
            STATE.with(|c| {
                if let Ok(mut g) = c.try_borrow_mut() {
                    if let Some(s) = g.as_mut() {
                        s.pressed = s.lay.hit(x, y);
                    }
                }
            });
            SetCapture(hwnd);
            return 0;
        }
        WM_LBUTTONUP => {
            ReleaseCapture();
            let (x, y) = point(lparam);
            let what = STATE.with(|c| {
                let mut g = c.try_borrow_mut().ok()?;
                let s = g.as_mut()?;
                let clicked = layout::click(s.pressed, s.lay.hit(x, y));
                s.pressed = Hit::None;
                Some((clicked, layout::allow_armed(s.settled_at, GetTickCount64())))
            });
            match what {
                Some((Hit::NotNow, _)) => finish(false),
                Some((Hit::Allow, true)) => finish(true),
                _ => {}
            }
            return 0;
        }
        WM_CAPTURECHANGED => {
            STATE.with(|c| {
                if let Ok(mut g) = c.try_borrow_mut() {
                    if let Some(s) = g.as_mut() {
                        s.pressed = Hit::None;
                    }
                }
            });
        }
        WM_MOUSEWHEEL => {
            on_wheel(wparam);
            return 0;
        }
        WM_KEYDOWN | WM_SYSKEYDOWN => {
            if wparam == VK_RETURN as WPARAM || wparam == VK_ESCAPE as WPARAM {
                finish(false);
            }
            return 0;
        }
        WM_CHAR | WM_SYSCHAR | WM_COMMAND => return 0,
        WM_TIMER if wparam == TIMER_TIMEOUT => finish(false),
        WM_CLOSE | WM_DESTROY | WM_ENDSESSION => finish(false),
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

pub fn run(req: Request) -> ! {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let instance = GetModuleHandleW(null());
        let main_class = wide("BaobooRosterHelper");
        let list_class = wide("BaobooRosterHelperList");
        for (name, proc) in [
            (
                &main_class,
                main_proc as unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
            ),
            (&list_class, list_proc),
        ] {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: instance,
                hIcon: null_mut(),
                hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                hbrBackground: null_mut(),
                lpszMenuName: null(),
                lpszClassName: name.as_ptr(),
            };
            if RegisterClassW(&wc) == 0 {
                STATE.with(|c| *c.borrow_mut() = None);
                crate::emit(&proto::decision(&req, false, &[]));
                std::process::exit(0);
            }
        }

        let mut cursor = POINT { x: 0, y: 0 };
        GetCursorPos(&mut cursor);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        GetMonitorInfoW(MonitorFromPoint(cursor, MONITOR_DEFAULTTOPRIMARY), &mut mi);
        let work = mi.rcWork;

        let title = wide("Baoboo");
        let main = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            main_class.as_ptr(),
            title.as_ptr(),
            WS_POPUP | WS_CLIPCHILDREN,
            work.left,
            work.top,
            10,
            10,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if main.is_null() {
            crate::emit(&proto::decision(&req, false, &[]));
            std::process::exit(0);
        }
        let dpi = GetDpiForWindow(main).max(96);
        let scale = dpi as f64 / 96.0;
        let px = |v: f64| (v * scale).round() as i32;
        let fonts = Fonts {
            title: make_font(px(17.0), 700),
            name: make_font(px(14.0), 600),
            sub: make_font(px(12.0), 400),
            note: make_font(px(12.0), 400),
            button: make_font(px(14.0), 700),
            avatar: make_font(px(14.0), 700),
            logo: make_font(px(22.0), 800),
        };
        let allow_title = proto::allow_title(req.items.len());
        let hdc = GetDC(main);
        let metrics = Metrics {
            scale,
            question_h: wrapped_height(hdc, fonts.title, &req.question, px(300.0), 3),
            note_h: wrapped_height(hdc, fonts.note, &req.note, px(352.0), 2),
            not_now_text_w: text_width(hdc, fonts.button, "Not now"),
            allow_text_w: text_width(hdc, fonts.button, &allow_title),
        };
        ReleaseDC(main, hdc);
        let lay = layout::compute(req.items.len(), &metrics);

        let list = CreateWindowExW(
            0,
            list_class.as_ptr(),
            null(),
            WS_CHILD | WS_VISIBLE | if lay.scrolls { WS_VSCROLL } else { 0 },
            lay.list.l,
            lay.list.t,
            lay.list.w(),
            lay.list.h(),
            main,
            null_mut(),
            instance,
            null(),
        );
        if list.is_null() {
            crate::emit(&proto::decision(&req, false, &[]));
            std::process::exit(0);
        }
        if lay.scrolls {
            let si = SCROLLINFO {
                cbSize: std::mem::size_of::<SCROLLINFO>() as u32,
                fMask: SIF_RANGE | SIF_PAGE | SIF_POS,
                nMin: 0,
                nMax: lay.content_h - 1,
                nPage: lay.list.h() as u32,
                nPos: 0,
                nTrackPos: 0,
            };
            SetScrollInfo(list, SB_VERT, &si, 1);
        }
        let round: u32 = 2;
        DwmSetWindowAttribute(main, 33, (&round as *const u32).cast(), 4);

        let timeout_s = req
            .timeout_s
            .unwrap_or(proto::DEFAULT_TIMEOUT_S)
            .clamp(1, 24 * 3600);
        let (w, h) = (lay.w, lay.h);
        let rendered: Vec<String> = req.items.iter().map(|i| i.id.clone()).collect();
        let pal: &'static Palette = if dark_mode() { &DARK } else { &LIGHT };
        STATE.with(|c| {
            *c.borrow_mut() = Some(State {
                req,
                rendered,
                lay,
                scale,
                pal,
                fonts,
                main,
                list,
                scroll: 0,
                pressed: Hit::None,
                settled_at: GetTickCount64(),
            })
        });
        let x = work.left + ((work.right - work.left) - w) / 2;
        let y = work.top + ((work.bottom - work.top) - h) / 2;
        SetWindowPos(main, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE);
        ShowWindow(main, SW_SHOWNOACTIVATE);
        STATE.with(|c| {
            if let Some(s) = c.borrow_mut().as_mut() {
                s.settled_at = GetTickCount64();
                debug_assert!(s.main == main);
            }
        });
        SetTimer(main, TIMER_TIMEOUT, (timeout_s * 1000) as u32, None);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            DispatchMessageW(&msg);
        }
    }
    finish(false)
}
