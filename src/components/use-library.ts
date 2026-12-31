"use client";

import { useCallback, useEffect, useState } from "react";

type LibraryDocument = { id: string; title: string; departmentId: string | null };

/** The documents the user may read, to name them and give them the colour of their department. */
export function useLibrary() {
  const [library, setLibrary] = useState<LibraryDocument[]>([]);
  useEffect(() => {
    fetch("/api/chat/sources")
      .then((response) => (response.ok ? response.json() : {}))
      .then((json: { sources?: LibraryDocument[] }) => setLibrary(json.sources ?? []))
      .catch(() => {});
  }, []);
  const departmentOf = useCallback((id: string) => library.find((doc) => doc.id === id)?.departmentId, [library]);
  return { library, departmentOf };
}
