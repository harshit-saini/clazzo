import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";

export interface UseApiDataResult<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Fetches once (and again whenever `deps` change or `reload` is called),
 * tracking loading/error state so a page can show a spinner and a retry
 * button instead of staying blank forever when a request fails — the
 * previous `api.get(...).then(setX)` pattern had no `.catch`, so any
 * failure (including a 401 on session expiry) just silently never called
 * `setX` again.
 */
export function useApiData<T>(fetcher: () => Promise<T>, deps: unknown[] = []): UseApiDataResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const [unreachable, setUnreachable] = useState(false);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  // A page that failed for lack of a connection loads itself when the
  // connection is back, as the offline banner promises.
  useEffect(() => {
    if (!unreachable) return;
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [unreachable, reload]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setUnreachable(false);
    fetcherRef
      .current()
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
        setUnreachable(err instanceof ApiError && err.isNetworkError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  return { data, loading, error, reload };
}
