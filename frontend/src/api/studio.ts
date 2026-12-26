import { api, postNdjsonAi } from "./client";

export type StudioKind =
  | "create_novel" | "update_novel" | "archive_novel" | "unarchive_novel"
  | "create_chapter" | "append_chapter" | "revise_chapter" | "delete_chapter"
  | "create_character" | "create_memo";
export type StudioCharacter = { name: string; profile: string; notes?: string };
export type StudioChapter = { title: string; summary: string; content: string };
export type StudioPayload = Partial<StudioCharacter & StudioChapter> & {
  genre?: string; background?: string; writing_style?: string; outline?: string;
  body?: string; chapters?: StudioChapter[]; characters?: StudioCharacter[];
};
export type StudioLink = { novel_id: number; chapter_id?: number | null; title: string };
export type StudioAction = {
  id: number; kind: StudioKind; status: "pending" | "applied" | "undone" | "dismissed";
  novel_id: number | null; chapter_id: number | null; payload: StudioPayload; before?: StudioPayload | null;
};
export type StudioMessage = {
  id: number; role: "assistant" | "user"; content: string; created_at: string;
  actions: StudioAction[]; sources?: string[]; links?: StudioLink[];
};
export type Scope = { novel_ids: number[]; chapter_id: number | null };
export type ThreadSummary = Scope & {
  id: number; title: string; updated_at: string;
  pending_message?: string | null; pending_request_id?: string | null;
};
export type Thread = ThreadSummary & { messages: StudioMessage[] };
export type StudioOperation = "apply" | "undo" | "dismiss";
export type Turn = {
  request_id: string; message: string; selection?: string; selection_start?: number; expected_revision?: string;
  expected_scope?: Scope;
};
const path = "/studio/threads";
const prefs = "/studio/preferences";

export class StudioResponseError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

async function send(id: number, turn: Turn, onToken: (text: string) => void, signal: AbortSignal): Promise<Thread> {
  let thread: Thread | undefined;
  await postNdjsonAi(path + "/" + id + "/messages", turn, {
    accept: "application/x-ndjson, application/json", signal, onToken,
    onFrame(frame) {
      if (typeof frame.error === "string") throw new StudioResponseError(frame.error, Number(frame.status));
      // Also accept a single JSON response from a non-streaming server.
      const result = (frame.thread ?? frame) as Partial<Thread>;
      if (result.id === id && Array.isArray(result.messages)) thread = result as Thread;
    },
  });
  if (!thread) throw new StudioResponseError("");
  return thread;
}

export const studioApi = {
  list: async () => (await api.get<ThreadSummary[]>(path)).data,
  create: async (scope: Scope) => (await api.post<Thread>(path, scope)).data,
  get: async (id: number) => (await api.get<Thread>(path + "/" + id)).data,
  patch: async (id: number, fields: Partial<Scope> & {title?: string; expected_scope?: Scope}) =>
    (await api.patch<Thread>(path + "/" + id, fields)).data,
  remove: async (id: number) => api.delete(path + "/" + id),
  send,
  cancel: async (id: number, request_id: string) =>
    (await api.post<Thread>(path + "/" + id + "/cancel", { request_id })).data,
  action: async (id: number, action: number, operation: StudioOperation, payload?: StudioPayload) =>
    (await api.post<Thread>(path + "/" + id + "/actions/" + action + "/" + operation, { payload })).data,
  preferences: async () => (await api.get<{ instructions: string }>(prefs)).data.instructions,
  setPreferences: async (instructions: string) => api.put(prefs, { instructions }),
};
