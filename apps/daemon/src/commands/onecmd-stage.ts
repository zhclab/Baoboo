// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ONECMD_COMPUTER_ROUTES } from "@baoboo/protocol/onecmd-owner";
import {
  OnecmdCommitSchema,
  OnecmdProposalSchema,
  OnecmdHostContextSchema,
  OnecmdStageResultSchema,
  onecmdAdoptedMessage,
  onecmdCue,
  onecmdReserveMessage,
  onecmdStageMessage,
  onecmdStatusMessage,
  onecmdStopMessage,
  onecmdTarget,
  sameOnecmdTarget,
  type OnecmdCommit,
  type OnecmdProposal,
  type OnecmdReservation,
  type OnecmdStop,
  type OnecmdTarget,
} from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import { serverSays } from "../api/errors.js";
import type { DeviceKey } from "../core/keys.js";

export interface OnecmdLocalTransport {
  reserve(ticket: string): Promise<unknown>;
  stage(
    ticket: string,
    reservation: OnecmdReservation,
    proposal: OnecmdProposal,
    signature: string,
  ): Promise<unknown>;
  result(
    ticket: string,
    target: OnecmdTarget,
    signature: string,
    signal: AbortSignal,
  ): Promise<unknown>;
}

export function onecmdHttpTransport(
  api: ApiClient,
  key: Pick<DeviceKey, "publicKeyB64" | "sign">,
): OnecmdLocalTransport & {
  stop(ticket: string, stop: OnecmdStop): Promise<void>;
  adopted(ticket: string, target: OnecmdTarget): Promise<void>;
} {
  const r = ONECMD_COMPUTER_ROUTES;
  const post = async <T>(
    computerRoute: { path: string; responses: { 200: import("zod").ZodType<T> } },
    body: Record<string, unknown>,
    o: { signal?: AbortSignal; maxRetries?: number } = {},
  ): Promise<T> =>
    (
      await api.request("POST", computerRoute.path, {
        auth: false,
        body: { v: 1, ...body },
        schema: computerRoute.responses[200],
        ...o,
      })
    ).data;
  const publicKey = key.publicKeyB64;
  return {
    reserve: async (ticket) =>
      post(r.onecmd_computer_reserve, {
        ticket,
        publicKey,
        signature: key.sign(onecmdReserveMessage(ticket, publicKey)),
      }),
    stage: (ticket, reservation, proposal, signature) =>
      post(r.onecmd_computer_stage, {
        ticket,
        expected_owner_id: reservation.ownerActorId,
        reservation,
        proposal,
        signature,
      }),
    result: (ticket, target, signature, signal) =>
      post(r.onecmd_computer_result, { ticket, target, signature }, { signal, maxRetries: 0 }),
    adopted: async (ticket, target) => {
      const signature = key.sign(onecmdAdoptedMessage(target));
      await post(r.onecmd_computer_adopted, { ticket, target, signature }, { maxRetries: 1 });
    },
    stop: async (ticket, stop) => {
      const signature = key.sign(onecmdStopMessage(ticket, publicKey, stop));
      await post(r.onecmd_computer_stop, { ticket, publicKey, stop, signature }, { maxRetries: 1 });
    },
  };
}

const mismatch = () => new Error("Baoboo could not verify this exact pending conversation.");

const future = (s: string, now: () => number): boolean => now() < Date.parse(s);

export async function readOnecmdHostContext(ticket: string, transport: OnecmdLocalTransport) {
  const got = OnecmdHostContextSchema.parse(await transport.reserve(ticket));
  if (got.owner.id !== got.reservation.ownerActorId) throw mismatch();
  return got;
}

export async function stageOnecmdLocally(o: {
  ticket: string;
  locallyConfirmedOwnerId: string;
  proposal: OnecmdProposal;
  transport: OnecmdLocalTransport;
  persistPinnedLocalThread(r: OnecmdReservation, p: OnecmdProposal): Promise<void>;
  signLocal(message: string): Promise<string>;
  now?: () => number;
}) {
  const now = o.now ?? Date.now;
  const { reservation: r } = await readOnecmdHostContext(o.ticket, o.transport);
  const p = OnecmdProposalSchema.parse(o.proposal);
  if (r.ownerActorId !== o.locallyConfirmedOwnerId || !future(r.expiresAt, now)) throw mismatch();
  await o.persistPinnedLocalThread(r, p);
  if (!future(r.expiresAt, now)) throw mismatch();
  const signature = await o.signLocal(onecmdStageMessage(r, p));
  if (!future(r.expiresAt, now)) throw mismatch();
  const got = OnecmdStageResultSchema.parse(await o.transport.stage(o.ticket, r, p, signature));
  if (
    !sameOnecmdTarget(got, onecmdTarget(r, p)) ||
    got.expiresAt !== r.expiresAt ||
    !future(got.expiresAt, now)
  )
    throw mismatch();
  const checkCode = await onecmdCue(r, p, got.cueNonce);
  if (got.checkCode !== checkCode || !future(got.expiresAt, now)) throw mismatch();
  return { target: onecmdTarget(r, p), checkCode };
}

export type OnecmdOutcome = "waiting" | "canceled" | "gone" | OnecmdCommit | undefined;

export async function readOnecmdResultLocally(o: {
  ticket: string;
  target: OnecmdTarget;
  checkCode: string;
  transport: Pick<OnecmdLocalTransport, "result">;
  signLocal(message: string): Promise<string>;
}): Promise<OnecmdOutcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expiry = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(undefined);
      }, 5_000);
    });
    const read = async (): Promise<OnecmdOutcome> => {
      const signature = await o.signLocal(onecmdStatusMessage(o.target));
      if (controller.signal.aborted) return undefined;
      const got = (await o.transport.result(o.ticket, o.target, signature, controller.signal)) as
        { state?: unknown; commit?: unknown } | undefined;
      if (got?.state === "waiting" || got?.state === "canceled") return got.state;
      if (got?.state !== "shared") return undefined;
      const commit = OnecmdCommitSchema.safeParse(got.commit);
      return commit.success &&
        sameOnecmdTarget(commit.data, o.target) &&
        commit.data.checkCode === o.checkCode
        ? commit.data
        : undefined;
    };
    return await Promise.race([read(), expiry]);
  } catch (e) {
    if (serverSays(e, "not_found")) return "gone";
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
