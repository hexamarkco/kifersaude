import { useEffect, useState } from "react";

type Result<T> = { status: "loading" } | { status: "error" } | { status: "ready"; data: T };

export function usePublicArticles<T>(load: (signal: AbortSignal) => Promise<T>): Result<T> {
  const [result, setResult] = useState<{ load: typeof load; value: Result<T> }>();
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ load, value: { status: "ready", data } }); },
      () => { if (!controller.signal.aborted) setResult({ load, value: { status: "error" } }); },
    );
    return () => controller.abort();
  }, [load]);

  return result?.load === load ? result.value : { status: "loading" };
}
