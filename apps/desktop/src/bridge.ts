// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export type AgentState = "online" | "connecting" | "offline" | "paused";

export interface PairedAgent {
  held_by?: string;
  held_old?: true;
  id: string;
  actor_id: string;
  device_id: string;
  driver: string;
  state: AgentState;
  update_needed?: "client_too_old" | "upgrade_required";
  ended?: "removed" | "account_deleted";
}

export interface DaemonStatus {
  version: string;
  state: "online" | "offline" | "paused" | "unpaired";
  paused: boolean;
  server: string;
  agents: PairedAgent[];
  background_refused?: string;
  background_start_failed?: true;
  older_program?: true;
  others_running?: true;
  others_ended?: true;
  finishing?: "pause" | "restart";
  update_notice?: UpdateNote;
}

export interface UpdateNote {
  version: string;
  changed: string[];
  failed: string[];
}

export interface SwitchResult {
  result: "switched" | "nothing" | "not_stopped" | "failed";
  message?: string;
}

export interface PairingResult {
  handle: string;
  fingerprint: string;
}

export interface ToolsResultItem {
  app: string;
  ok: boolean;
  changed?: boolean;
  message: string;
  reason?: "install" | "settings";
}
export interface ToolsSetup {
  found: string[];
  results: ToolsResultItem[];
  sentence: string;
}

export type OAuthProvider = "google" | "github";

export interface AuthCallback {
  attempt_id?: string;
  code: string;
  code_verifier: string;
}

export interface OwnerDeviceInfo {
  key_id: string;
  public_key: string;
  code: string;
  name: string;
}
export interface OwnerTurnArgs {
  owner_id: string;
  ai_id: string;
  conversation_id: string;
  client_msg_id: string;
  text: string;
  attachments: string[];
}

export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

export type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
export type Unlisten = () => void;
export type ListenFn = (event: string, handler: (payload: unknown) => void) => Promise<Unlisten>;

export type SidecarState = "starting" | "running" | "backoff" | "failed" | "stopped";
const SIDECAR_STATES = ["starting", "running", "backoff", "failed", "stopped"];

export const FILE_SCHEME = "baoboo-file";

export interface DesktopBridge {
  getStatus(): Promise<DaemonStatus>;
  listAgents(): Promise<PairedAgent[]>;
  startPairing(token: string, opts?: { deviceName?: string }): Promise<PairingResult>;
  pauseAll(): Promise<DaemonStatus>;
  resumeAll(): Promise<DaemonStatus>;
  stopOthers(): Promise<DaemonStatus>;
  removeEnded(): Promise<DaemonStatus>;
  replaceOlder(): Promise<SwitchResult>;
  ackUpdate(): Promise<void>;
  connectTools(agentId?: string): Promise<ToolsSetup>;
  disconnectTools(): Promise<ToolsResultItem[]>;
  beginSystemBrowserSignIn(provider: OAuthProvider, attemptId?: string): Promise<void>;
  cancelSystemBrowserSignIn(attemptId?: string): Promise<void>;
  takeSignInCallback(attemptId?: string): Promise<AuthCallback | null>;
  onSignInCallbackReady(handler: (attemptId: string) => void): Promise<Unlisten>;
  interruptedSignIn(): Promise<OAuthProvider | null>;
  getSessionToken(): Promise<string | null>;
  setSessionToken(token: string): Promise<void>;
  clearSessionToken(preserveSignIn?: boolean): Promise<void>;
  testSignIn(name: string, secret: string): Promise<void>;
  getSidecarState(): Promise<SidecarState>;
  onSidecarState(handler: (s: SidecarState) => void): Promise<Unlisten>;
  fileUrl(fileId: string, opts?: { thumb?: boolean }): string;
  saveFile?(id: string, filename: string, kind?: "attachment" | "export"): Promise<string>;
  onStatus(handler: (s: DaemonStatus) => void): Promise<Unlisten>;
  ownerDeviceInfo(ownerId: string): Promise<OwnerDeviceInfo>;
  ownerDeviceRetire(): Promise<string | null>;
  signOwnerTurn(args: OwnerTurnArgs): Promise<Record<string, unknown>>;
  signOwnerRegister(ownerId: string, aiId: string): Promise<Record<string, unknown>>;
  signOwnerPermission(a: {
    ownerId: string;
    aiId: string;
    conversationId: string;
    requestId: string;
    toolName: string;
    inputPreview: string;
    cwd: string | null;
  }): Promise<{
    key_id: string;
    signed_at: string;
    sig: string;
  }>;
  onPairProgress(handler: (line: string) => void): Promise<Unlisten>;
  notify(n: { title: string; body?: string; tag?: string; url?: string }): Promise<void>;
  notifyPermission(): Promise<"granted" | "denied" | "default" | "unknown">;
  openNotificationSettings(): Promise<void>;
  onOpenPath(handler: (e: { url: string }) => void): Promise<Unlisten>;
  launchAtLogin(on?: boolean): Promise<boolean>;
  onAuthCallback(handler: (c: AuthCallback) => void, attemptId?: string): Promise<Unlisten>;
  onAuthError(
    handler: (e: { code: string; message: string }) => void,
    attemptId?: string,
  ): Promise<Unlisten>;
}

const STATES = ["online", "offline", "paused", "unpaired"];
const AGENT_STATES = ["online", "connecting", "offline", "paused"];

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseAgent(v: unknown): PairedAgent {
  if (
    !isObj(v) ||
    typeof v.id !== "string" ||
    typeof v.actor_id !== "string" ||
    typeof v.device_id !== "string" ||
    typeof v.driver !== "string" ||
    typeof v.state !== "string" ||
    !AGENT_STATES.includes(v.state)
  )
    throw new BridgeError("bad_response", "malformed agent from the desktop shell");
  return v as unknown as PairedAgent;
}

export function parseStatus(v: unknown): DaemonStatus {
  if (
    !isObj(v) ||
    typeof v.version !== "string" ||
    typeof v.state !== "string" ||
    !STATES.includes(v.state) ||
    typeof v.paused !== "boolean" ||
    typeof v.server !== "string" ||
    !Array.isArray(v.agents)
  )
    throw new BridgeError("bad_response", "malformed status from the desktop shell");
  return { ...(v as unknown as DaemonStatus), agents: v.agents.map(parseAgent) };
}

function toBridgeError(e: unknown): BridgeError {
  if (e instanceof BridgeError) return e;
  if (isObj(e) && typeof e.code === "string")
    return new BridgeError(e.code, typeof e.message === "string" ? e.message : e.code);
  return new BridgeError(
    "failed",
    typeof e === "string" ? e : e instanceof Error ? e.message : "unknown error",
  );
}

const DOWNLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type FileSrcFn = (path: string, protocol: string) => string;

const macFileSrc: FileSrcFn = (path, protocol) =>
  `${protocol}://localhost/${encodeURIComponent(path)}`;

export function createBridge(
  invoke: InvokeFn,
  listen: ListenFn,
  fileSrc: FileSrcFn = macFileSrc,
): DesktopBridge & Required<Pick<DesktopBridge, "saveFile">> {
  const call = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
    try {
      return await invoke(cmd, args);
    } catch (e) {
      throw toBridgeError(e);
    }
  };
  const on = <T>(
    event: string,
    map: (p: unknown) => T,
    handler: (v: T) => void,
  ): Promise<Unlisten> =>
    listen(event, (p) => {
      try {
        handler(map(p));
      } catch {
      }
    });

  const takeSignInCallback = async (attemptId?: string): Promise<AuthCallback | null> => {
    const p = await call("auth_take_callback", attemptId ? { attemptId } : undefined);
    if (p === null || p === undefined) return null;
    if (
      !isObj(p) ||
      typeof p.code !== "string" ||
      typeof p.code_verifier !== "string" ||
      typeof p.attempt_id !== "string" ||
      (attemptId !== undefined && p.attempt_id !== attemptId)
    )
      throw new BridgeError("bad_response", "malformed sign-in callback");
    return { code: p.code, code_verifier: p.code_verifier, attempt_id: p.attempt_id };
  };
  const onSignInCallbackReady = (handler: (attemptId: string) => void) =>
    on(
      "baoboo:auth-callback",
      (p) => {
        if (!isObj(p) || typeof p.attempt_id !== "string") throw new Error("bad event");
        return p.attempt_id;
      },
      handler,
    );

  return {
    async getStatus() {
      return parseStatus(await call("daemon_status"));
    },
    async listAgents() {
      const v = await call("daemon_list_agents");
      if (!Array.isArray(v)) throw new BridgeError("bad_response", "malformed agent list");
      return v.map(parseAgent);
    },
    async startPairing(token, opts) {
      const t = token.trim();
      if (!t) throw new BridgeError("invalid_args", "the setup code is empty");
      const args: Record<string, unknown> = { token: t };
      if (opts?.deviceName !== undefined) args.name = opts.deviceName;
      const v = await call("daemon_start_pairing", args);
      if (!isObj(v) || typeof v.handle !== "string" || typeof v.fingerprint !== "string")
        throw new BridgeError("bad_response", "malformed connect result");
      return { handle: v.handle, fingerprint: v.fingerprint };
    },
    async notify(n) {
      const title = n.title.trim();
      if (!title) throw new BridgeError("invalid_args", "the notice has no title");
      await call("desktop_notify", {
        title,
        ...(n.body ? { body: n.body } : {}),
        ...(n.url ? { url: n.url } : {}),
        ...(n.tag ? { tag: n.tag } : {}),
      });
    },
    async notifyPermission() {
      const v = await call("desktop_notify_permission");
      if (v !== "granted" && v !== "denied" && v !== "default" && v !== "unknown")
        throw new BridgeError("bad_response", "malformed notification permission");
      return v;
    },
    async openNotificationSettings() {
      await call("desktop_open_notification_settings");
    },
    async launchAtLogin(on) {
      const v = await call("desktop_launch_at_login", on === undefined ? {} : { on });
      if (typeof v !== "boolean")
        throw new BridgeError("bad_response", "malformed launch-at-login answer");
      return v;
    },
    async connectTools(agentId) {
      if (agentId !== undefined && !UUID.test(agentId))
        throw new BridgeError("invalid_args", "not an actor id");
      const v = await call("daemon_connect_tools", agentId ? { agentId } : {});
      if (
        !isObj(v) ||
        !Array.isArray(v.found) ||
        !Array.isArray(v.results) ||
        typeof v.sentence !== "string"
      )
        throw new BridgeError("bad_response", "malformed tools result");
      return v as unknown as ToolsSetup;
    },
    async disconnectTools() {
      const v = await call("daemon_disconnect_tools");
      if (!isObj(v) || !Array.isArray(v.results))
        throw new BridgeError("bad_response", "malformed tools result");
      return v.results as ToolsResultItem[];
    },
    async pauseAll() {
      return parseStatus(await call("daemon_pause"));
    },
    async resumeAll() {
      return parseStatus(await call("daemon_resume"));
    },
    async stopOthers() {
      return parseStatus(await call("daemon_stop_others"));
    },
    async removeEnded() {
      return parseStatus(await call("daemon_remove_ended"));
    },
    async replaceOlder() {
      const v = await call("daemon_replace_older");
      const ok = ["switched", "nothing", "not_stopped", "failed"];
      if (!isObj(v) || typeof v.result !== "string" || !ok.includes(v.result))
        throw new BridgeError("bad_response", "malformed switch result");
      return v as unknown as SwitchResult;
    },
    async ackUpdate() {
      await call("daemon_ack_update");
    },
    async beginSystemBrowserSignIn(provider, attemptId = crypto.randomUUID()) {
      await call("auth_begin_system_browser", { provider, attemptId });
    },
    async cancelSystemBrowserSignIn(attemptId) {
      await call("auth_cancel", attemptId ? { attemptId } : undefined);
    },
    takeSignInCallback,
    onSignInCallbackReady,
    async interruptedSignIn() {
      const v = await call("auth_interrupted");
      if (v === null || v === undefined) return null;
      if (v !== "google" && v !== "github")
        throw new BridgeError("bad_response", "malformed sign-in note");
      return v;
    },
    async ownerDeviceInfo(ownerId) {
      const v = await call("owner_device_info", { ownerId });
      if (
        !isObj(v) ||
        typeof v.key_id !== "string" ||
        typeof v.public_key !== "string" ||
        typeof v.code !== "string" ||
        typeof v.name !== "string"
      )
        throw new BridgeError("bad_response", "malformed device from the desktop shell");
      return { key_id: v.key_id, public_key: v.public_key, code: v.code, name: v.name };
    },
    async ownerDeviceRetire() {
      const v = await call("owner_device_retire");
      if (v !== null && typeof v !== "string")
        throw new BridgeError("bad_response", "malformed device from the desktop shell");
      return v;
    },
    async signOwnerTurn(args) {
      const v = await call("owner_sign_turn", { args });
      if (!isObj(v)) throw new BridgeError("bad_response", "malformed signature");
      return v;
    },
    async signOwnerRegister(ownerId, aiId) {
      const v = await call("owner_sign_register", { ownerId, aiId });
      if (!isObj(v)) throw new BridgeError("bad_response", "malformed signature");
      return v;
    },
    async signOwnerPermission(a) {
      const v = await call("owner_sign_permission", {
        ownerId: a.ownerId,
        aiId: a.aiId,
        conversationId: a.conversationId,
        requestId: a.requestId,
        toolName: a.toolName,
        inputPreview: a.inputPreview,
        cwd: a.cwd,
      });
      if (
        !isObj(v) ||
        typeof v.key_id !== "string" ||
        typeof v.signed_at !== "string" ||
        typeof v.sig !== "string"
      )
        throw new BridgeError("bad_response", "malformed signature");
      return { key_id: v.key_id, signed_at: v.signed_at, sig: v.sig };
    },
    async getSessionToken() {
      const v = await call("auth_token_get");
      if (v === null || v === undefined) return null;
      if (typeof v !== "string")
        throw new BridgeError("bad_response", "the sign-in could not be read");
      return v;
    },
    async setSessionToken(token) {
      if (!token) throw new BridgeError("invalid_args", "the sign-in is empty");
      await call("auth_token_set", { token });
    },
    async clearSessionToken(preserveSignIn) {
      await call("auth_token_clear", preserveSignIn ? { preserveSignIn } : undefined);
    },
    async testSignIn(name, secret) {
      await call("auth_test_sign_in", { name, secret });
    },
    async getSidecarState() {
      const v = await call("sidecar_state");
      if (typeof v !== "string" || !SIDECAR_STATES.includes(v))
        throw new BridgeError("bad_response", "malformed sidecar state");
      return v as SidecarState;
    },
    onSidecarState: (h) =>
      on(
        "baoboo:sidecar-state",
        (p) => {
          if (typeof p !== "string" || !SIDECAR_STATES.includes(p)) throw new Error("bad event");
          return p as SidecarState;
        },
        h,
      ),
    fileUrl(fileId, opts) {
      if (!UUID.test(fileId)) throw new BridgeError("invalid_args", "not a file id");
      return fileSrc(fileId.toLowerCase(), FILE_SCHEME) + (opts?.thumb ? "?thumb=1" : "");
    },
    async saveFile(id, filename, kind = "attachment") {
      if (typeof id !== "string" || id.length !== 36 || !DOWNLOAD_ID.test(id))
        throw new BridgeError("invalid_args", "Expected a Baoboo file or export ID.");
      let saved: unknown;
      try {
        saved = await call("file_save", { id: id.toLowerCase(), filename, kind });
      } catch (err) {
        const e = toBridgeError(err);
        if (
          e.code === "failed" &&
          /^Command file_save (not found|not allowed by ACL)$/i.test(e.message)
        ) {
          throw new BridgeError("unsupported", "This app version cannot save downloads.");
        }
        throw e;
      }
      if (typeof saved !== "string" || !saved.trim() || /^[.]/.test(saved) || /[/\\]/.test(saved))
        throw new BridgeError("bad_response", "Expected a saved filename.");
      return saved;
    },
    onStatus: (h) => on("baoboo:status", parseStatus, h),
    onPairProgress: (h) =>
      on(
        "baoboo:pair-progress",
        (p) => {
          if (!isObj(p) || typeof p.line !== "string") throw new Error("bad event");
          return p.line;
        },
        h,
      ),
    onOpenPath: (h) =>
      on(
        "baoboo:open",
        (p) => {
          if (!isObj(p) || typeof p.url !== "string") throw new Error("bad event");
          return { url: p.url };
        },
        h,
      ),
    onAuthCallback: (h, attemptId) =>
      onSignInCallbackReady((id) => {
        if (id !== attemptId) return;
        void takeSignInCallback(id).then(
          (callback) => {
            if (callback) h(callback);
          },
          () => undefined,
        );
      }),
    onAuthError: (h, attemptId) =>
      on(
        "baoboo:auth-error",
        (p) => {
          if (!isObj(p) || typeof p.code !== "string" || typeof p.attempt_id !== "string")
            throw new Error("bad event");
          return {
            attemptId: p.attempt_id,
            code: p.code,
            message: typeof p.message === "string" ? p.message : p.code,
          };
        },
        (e) => {
          if (e.attemptId === attemptId) h({ code: e.code, message: e.message });
        },
      ),
  };
}

export function isDesktop(g: object = globalThis): boolean {
  return "__TAURI_INTERNALS__" in g;
}

export async function getDesktopBridge(g: object = globalThis): Promise<DesktopBridge | null> {
  if (!isDesktop(g)) return null;
  const [{ invoke, convertFileSrc }, { listen }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
  ]);
  const bridge: DesktopBridge = createBridge(
    (cmd, args) => invoke(cmd, args),
    (event, handler) => listen(event, (e) => handler(e.payload)),
    convertFileSrc,
  );
  if ((g as { __BAOBOO_FILE_SAVE__?: boolean }).__BAOBOO_FILE_SAVE__ !== true)
    delete bridge.saveFile;
  return bridge;
}
