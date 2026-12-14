import React, { useContext, useEffect, useState } from "react";
import type { WorkbenchSourceDetailDto } from "@tracecraft/core";
import { api } from "../api.js";
import { usePdfSource } from "../utils/usePdfSource.js";
import { EvidenceContext } from "./EvidenceActions.js";

// An editor opened outside the main reader must copy from its own source.
export function SourceEvidence({sourceId, children}: React.PropsWithChildren<{sourceId?: string | null}>) {
  const state = useContext(EvidenceContext)!;
  const slug = state.slug;
  const external = sourceId && sourceId !== state.meta?.source_id ? sourceId : null;
  const [detail, setDetail] = useState<WorkbenchSourceDetailDto>();
  useEffect(() => {
    if (!external || !slug) return;
    let disposed = false;
    api.getSourceDetail(slug, external).then(d => { if (!disposed) setDetail(d); })
      .catch(e => { if (!disposed) state.toast(e.message, true); });
    return () => { disposed = true; };
  }, [slug, external]);
  const current = external && detail?.meta.source_id === external ? detail : undefined;
  const pdf = usePdfSource(slug, current?.meta ?? null, current?.blocks ?? []);
  if (!external) return <>{children}</>;
  return <EvidenceContext.Provider value={{...state, meta:current?.meta ?? null, blocks:current?.blocks ?? [], pdf}}>
    {children}
  </EvidenceContext.Provider>;
}
