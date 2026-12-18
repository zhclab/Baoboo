// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub l: i32,
    pub t: i32,
    pub r: i32,
    pub b: i32,
}

impl Rect {
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.l && x < self.r && y >= self.t && y < self.b
    }
    pub fn w(&self) -> i32 {
        self.r - self.l
    }
    pub fn h(&self) -> i32 {
        self.b - self.t
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hit {
    None,
    NotNow,
    Allow,
}

pub struct Metrics {
    pub scale: f64,
    pub question_h: i32,
    pub note_h: i32,
    pub not_now_text_w: i32,
    pub allow_text_w: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    pub w: i32,
    pub h: i32,
    pub logo: Rect,
    pub question: Rect,
    pub list_box: Rect,
    pub list: Rect,
    pub content_h: i32,
    pub row_h: i32,
    pub row_gap: i32,
    pub scrolls: bool,
    pub note: Rect,
    pub not_now: Rect,
    pub allow: Rect,
}

pub const FIT_ROWS: usize = 4;

pub fn compute(n: usize, m: &Metrics) -> Layout {
    let s = |v: f64| (v * m.scale).round() as i32;
    let (pad_x, pad_top, pad_bottom, gap) = (s(24.0), s(24.0), s(20.0), s(14.0));
    let inner = s(352.0);
    let (row_h, row_gap, box_pad) = (s(36.0), s(10.0), s(12.0));
    let n = n as i32;

    let logo = Rect {
        l: pad_x,
        t: pad_top,
        r: pad_x + s(40.0),
        b: pad_top + s(40.0),
    };
    let q_l = logo.r + s(12.0);
    let question = Rect {
        l: q_l,
        t: pad_top,
        r: pad_x + inner,
        b: pad_top + m.question_h,
    };
    let mut y = pad_top + logo.h().max(m.question_h) + gap;

    let content_h = n * row_h + (n - 1).max(0) * row_gap;
    let scrolls = n as usize > FIT_ROWS;
    let viewport = if scrolls {
        (4.5 * row_h as f64) as i32 + 4 * row_gap
    } else {
        content_h
    };
    let list_box = Rect {
        l: pad_x,
        t: y,
        r: pad_x + inner,
        b: y + viewport + 2 * box_pad,
    };
    let list = Rect {
        l: list_box.l + box_pad,
        t: list_box.t + box_pad,
        r: list_box.r - box_pad,
        b: list_box.b - box_pad,
    };
    y = list_box.b + gap;

    let note = Rect {
        l: pad_x,
        t: y,
        r: pad_x + inner,
        b: y + m.note_h,
    };
    y = note.b + gap;

    let btn_h = s(36.0);
    let btn_w = |text_w: i32| (text_w + s(40.0)).max(s(92.0));
    let allow = Rect {
        l: pad_x + inner - btn_w(m.allow_text_w),
        t: y,
        r: pad_x + inner,
        b: y + btn_h,
    };
    let not_now_r = allow.l - s(10.0);
    let not_now = Rect {
        l: not_now_r - btn_w(m.not_now_text_w),
        t: y,
        r: not_now_r,
        b: y + btn_h,
    };
    y += btn_h + pad_bottom;

    Layout {
        w: pad_x * 2 + inner,
        h: y,
        logo,
        question,
        list_box,
        list,
        content_h,
        row_h,
        row_gap,
        scrolls,
        note,
        not_now,
        allow,
    }
}

impl Layout {
    pub fn hit(&self, x: i32, y: i32) -> Hit {
        if self.allow.contains(x, y) {
            Hit::Allow
        } else if self.not_now.contains(x, y) {
            Hit::NotNow
        } else {
            Hit::None
        }
    }

    pub fn row_top(&self, i: usize) -> i32 {
        i as i32 * (self.row_h + self.row_gap)
    }

    pub fn max_scroll(&self) -> i32 {
        (self.content_h - self.list.h()).max(0)
    }
}

pub fn click(down: Hit, up: Hit) -> Hit {
    if down == up {
        up
    } else {
        Hit::None
    }
}

pub const ARM_MS: u64 = 600;
pub fn allow_armed(shown_or_moved_at: u64, now: u64) -> bool {
    now.saturating_sub(shown_or_moved_at) >= ARM_MS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(scale: f64) -> Metrics {
        Metrics {
            scale,
            question_h: (44.0 * scale) as i32,
            note_h: (32.0 * scale) as i32,
            not_now_text_w: (52.0 * scale) as i32,
            allow_text_w: (40.0 * scale) as i32,
        }
    }

    #[test]
    fn a_short_list_grows_the_box_and_a_long_one_scrolls() {
        let one = compute(1, &m(1.0));
        assert_eq!(one.w, 400);
        assert!(!one.scrolls);
        assert_eq!(one.list.h(), one.content_h);
        assert_eq!(one.max_scroll(), 0);
        let four = compute(4, &m(1.0));
        assert!(!four.scrolls);
        assert_eq!(four.list.h(), 4 * 36 + 3 * 10);
        let twenty = compute(20, &m(1.0));
        assert!(twenty.scrolls);
        assert_eq!(twenty.list.h(), 162 + 40);
        assert_eq!(twenty.content_h, 20 * 36 + 19 * 10);
        assert!(twenty.max_scroll() > 0);
        assert_eq!(
            twenty.row_top(19) + twenty.row_h - twenty.max_scroll(),
            twenty.list.h()
        );
        assert_eq!(compute(5, &m(1.0)).h, twenty.h);
    }

    #[test]
    fn everything_stays_inside_the_window_and_nothing_overlaps() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            for n in [1, 4, 5, 20] {
                let l = compute(n, &m(scale));
                for r in [
                    l.logo, l.question, l.list_box, l.list, l.note, l.not_now, l.allow,
                ] {
                    assert!(
                        r.l >= 0 && r.t >= 0 && r.r <= l.w && r.b <= l.h,
                        "{r:?} outside at {scale} x{n}"
                    );
                    assert!(r.w() > 0 && r.h() > 0);
                }
                assert!(
                    l.question.b <= l.list_box.t
                        && l.list_box.b <= l.note.t
                        && l.note.b <= l.allow.t
                );
                assert!(l.not_now.r < l.allow.l, "buttons overlap");
                assert_eq!(l.not_now.t, l.allow.t);
            }
        }
    }

    #[test]
    fn a_long_allow_title_keeps_its_padding() {
        let mut wide = m(1.0);
        wide.allow_text_w = 120;
        let l = compute(7, &wide);
        assert_eq!(l.allow.w(), 160);
        assert!(l.not_now.l >= l.list_box.l);
    }

    #[test]
    fn only_the_two_buttons_are_clickable() {
        let l = compute(3, &m(1.0));
        let mid = |r: Rect| ((r.l + r.r) / 2, (r.t + r.b) / 2);
        let (ax, ay) = mid(l.allow);
        let (nx, ny) = mid(l.not_now);
        assert_eq!(l.hit(ax, ay), Hit::Allow);
        assert_eq!(l.hit(nx, ny), Hit::NotNow);
        for r in [l.logo, l.question, l.list_box, l.note] {
            let (x, y) = mid(r);
            assert_eq!(l.hit(x, y), Hit::None);
        }
        assert_eq!(l.hit(l.allow.r, ay), Hit::None);
        assert_eq!(l.hit((l.not_now.r + l.allow.l) / 2, ay), Hit::None);
    }

    #[test]
    fn a_click_needs_press_and_release_on_the_same_button() {
        assert_eq!(click(Hit::Allow, Hit::Allow), Hit::Allow);
        assert_eq!(click(Hit::NotNow, Hit::NotNow), Hit::NotNow);
        assert_eq!(click(Hit::NotNow, Hit::Allow), Hit::None);
        assert_eq!(click(Hit::None, Hit::Allow), Hit::None);
        assert_eq!(click(Hit::Allow, Hit::None), Hit::None);
    }

    #[test]
    fn allow_is_not_live_right_after_the_window_appears_or_moves() {
        assert!(!allow_armed(1000, 1000));
        assert!(!allow_armed(1000, 1000 + ARM_MS - 1));
        assert!(allow_armed(1000, 1000 + ARM_MS));
        assert!(!allow_armed(2000, 1000));
    }
}
