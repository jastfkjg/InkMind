import { useEffect, useState } from "react";
import { apiErrorMessage } from "@/api/client";

/** A single collection request supplies the directory and the active page. */
export function useRecordList<T extends { id: number }>(novelId: number, fetchList: (id: number) => Promise<T[]>) {
  const [entries, setEntries] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    void fetchList(novelId)
      .then(list => { if (active) setEntries(list); })
      .catch(error => { if (active) setLoadError(apiErrorMessage(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [novelId, fetchList, attempt]);
  return {
    entries, loading, loadError,
    reload: () => setAttempt(previous => previous + 1),
    remove: (id: number) => setEntries(previous => previous.filter(item => item.id !== id)),
  };
}
