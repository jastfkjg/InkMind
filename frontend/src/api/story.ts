import { api } from "./client";

export const storyLayers = ["book", "volume", "chapter", "character", "foreshadow"] as const;
export type StoryLayer = typeof storyLayers[number];
export type MemoryFields = {
  layer: StoryLayer;
  title: string;
  content: string;
  source_chapter_id: number | null;
  volume: string;
  secret: boolean;
  reveal_chapter_id: number | null;
};

export type StoryMemory = MemoryFields & {
  id: number;
  novel_id: number;
  status: "pending" | "confirmed";
  stale: boolean;
  updated_at: string;
};

export function storyApi(novelId: number) {
  const url = `/novels/${novelId}/memories`;
  return {
    async list(signal?: AbortSignal) {
      return (await api.get<StoryMemory[]>(url, { signal })).data;
    },
    async save(fields: MemoryFields, id?: number) {
      return (id == null ? await api.post<StoryMemory>(url, fields) :
        await api.patch<StoryMemory>(`${url}/${id}`, fields)).data;
    },
    async remove(id: number) {
      await api.delete(`${url}/${id}`);
    },
    async review(ids: number[], action: "confirm" | "ignore") {
      return (await api.post<StoryMemory[]>(`${url}/review`, { ids, action })).data;
    },
    async extract(chapterId: number, revision: string, provider: string | null) {
      return (await api.post<StoryMemory[]>(`${url}/extract`, {
        chapter_id: chapterId, expected_revision: revision, llm_provider: provider,
      })).data;
    },
  };
}

export type ContextMode = "generate" | "batch" | "rewrite" | "append" | "selection";
export type ContextRequest = {
  mode: ContextMode;
  summary?: string;
  title?: string;
  word_count?: number;
  chapter_count?: number;
  instruction?: string;
  content?: string;
};
export type ContextItem = {
  key: string;
  rule_key: string;
  kind: "background" | "style" | "summary" | "ending" | "character" | "memo" | "memory";
  title: string;
  text: string;
  tokens: number;
  selected: boolean;
  pinned: boolean;
  layer?: StoryLayer | null;
  source_id?: number | null;
};
export type ContextPreview = { items: ContextItem[]; base_tokens: number; estimated_tokens: number };

export async function fetchGenerationContext(novelId: number, chapterId: number, data: ContextRequest, signal?: AbortSignal) {
  const response = await api.post<ContextPreview>(`/novels/${novelId}/chapters/${chapterId}/generation-context`, data, { signal });
  if (!Array.isArray(response.data.items)) throw new Error("Invalid context response");
  return response.data;
}
