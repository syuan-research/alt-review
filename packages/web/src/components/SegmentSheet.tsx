import { translate, useI18n } from "../i18n/index.js";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CodeNode, Coding, Quotation, QuotationTarget, SourceListItemDto } from "@alt-review/core";
import { api, type SegmentLocation } from "../api.js";
import type { UndoEntry } from "../utils.js";
import { EvidenceActions } from "./EvidenceActions.js";
import { SourceEvidence } from "./SourceEvidence.js";
import { excerpt, SegmentPassage } from "./SegmentPassage.js";
import "./segment-sheet.css";

type Row = {c:Coding; q:Quotation; source:SourceListItemDto; loc?:SegmentLocation};
type Props = {
  slug:string; sources:SourceListItemDto[]; codes:CodeNode[]; codings:Coding[];
  quotes:Map<string,Quotation>; locations:Record<string,SegmentLocation>; initialCode?:string | null;
  refresh:()=>Promise<void>; onUndo:(item:UndoEntry)=>void; toast:(text:string,error?:boolean)=>void;
  jump:(id:string, opts:{quotationId:string})=>void;
  edit:(source:string, target:QuotationTarget, id:string|null, codes:string[], memo:string, rect:DOMRect, coding?:Coding, quote?:Quotation, anchor?:HTMLElement)=>void;
};
const initialFilters = {file:"",group:"",harness:"",text:"",field:"both",memo:false,uncoded:false,logic:"any",codes:[] as string[]};
const toggle = (ids:string[],id:string) => ids.includes(id) ? ids.filter(i=>i!==id) : [...ids,id];

function position({source,loc,q}:Row) {
  if (q.target.kind === "whole_source") return translate("k1079");
  if (!loc) return "";
  const prefix = source.harness === "pdf" ? "p." : source.content_kind === "document" ? "§" : "#";
  return prefix + loc.first + (loc.first === loc.last ? "" : "–" + loc.last);
}

export function SegmentSheet({slug,sources,codes,codings,quotes,locations,initialCode,refresh,onUndo,toast,jump,edit}:Props) {
  const { t: __t } = useI18n();
  const [layout,setLayout] = useState(() => localStorage.getItem("tc.segmentLayout") === "compare" ? "compare" : "table");
  const compare = layout === "compare";
  const [filter,setFilter] = useState({...initialFilters,codes:initialCode?[initialCode]:[]});
  const [checked,setChecked] = useState<string[]>([]);
  const [active,setActive] = useState("");
  const [expanded,setExpanded] = useState<string[]>([]);
  const [showNotes,setShowNotes] = useState(true);
  const [busy,setBusy] = useState(false);
  const [menu,setMenu] = useState<{rect:DOMRect; row?:Row; kind:string}>();
  const [name,setName] = useState("");
  const [from,setFrom] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const codeMap = useMemo(()=>new Map(codes.map(c=>[c.code_id,c])),[codes]);
  const usable = codes.filter(c=>!c.merged_into);
  const groups = [...new Set(sources.flatMap(s=>s.group?[s.group]:[]))];
  const harnesses = [...new Set(sources.map(s=>s.harness))];

  const all = useMemo(() => {
    const files = new Map(sources.map(s=>[s.source_id,s]));
    return codings.flatMap(c=>{
      const q = quotes.get(c.quotation_id), source = files.get(c.source_id);
      return q && source ? [{c,q,source,loc:locations[c.quotation_id]}] : [];
    });
  },[sources,codings,quotes,locations]);

  const counts = useMemo(() => {
    const totals = new Map<string,number>();
    for (const {c} of all) for (const id of c.code_ids) totals.set(id,(totals.get(id)??0)+1);
    return totals;
  },[all]);
  const rows = useMemo(() => {
    const needle = filter.text.trim().toLowerCase();
    const belongs = (id:string,root:string) => {
      let node = codeMap.get(id);
      const visited = new Set<string>();
      while (node && !visited.has(node.code_id)) {
        if (node.code_id === root) return true;
        visited.add(node.code_id);
        node = node.parent_id ? codeMap.get(node.parent_id) : undefined;
      }
      return false;
    };
    return all.filter(({c,q,source,loc})=>{
      if (filter.file && source.source_id!==filter.file || filter.group && source.group!==filter.group ||
          filter.harness && source.harness!==filter.harness || filter.memo && !c.memo.trim() ||
          filter.uncoded && c.code_ids.length) return false;
      const hit = (cid:string) => c.code_ids.some(id=>belongs(id,cid));
      if (filter.codes.length && !(filter.logic==="none" ? !filter.codes.some(hit)
        : filter.logic==="all" ? filter.codes.every(hit) : filter.codes.some(hit))) return false;
      if (!needle) return true;
      const text = excerpt(q,loc?.excerpt);
      const value = filter.field==="memo" ? c.memo : filter.field==="text" ? text :
        [text,c.memo,source.title,...c.code_ids.map(id=>codeMap.get(id)?.name)].join(" ");
      return value.toLowerCase().includes(needle);
    });
  },[filter,all,codeMap]);
  const lastIndex = useRef(0);
  const found = rows.findIndex(r=>r.c.coding_id===active);
  const index = found >= 0 ? found : active ? Math.max(0, Math.min(lastIndex.current,rows.length-1)) : 0;
  useLayoutEffect(()=>{ lastIndex.current=index; },[index]);
  const cur = rows[index];
  const selected = rows.filter(r=>checked.includes(r.c.coding_id));
  const touched = new Set(selected.flatMap(r=>r.c.code_ids));
  const filtered = filter.field!=="both" || filter.codes.length || filter.file || filter.group || filter.harness || filter.memo || filter.uncoded;
  const update = (patch:Partial<typeof filter>) => {setFilter(f=>({...f,...patch})); setChecked([]); setActive("");};
  const focus = (row:Row) => setActive(row.c.coding_id);
  const currentId = cur?.c.coding_id;
  useLayoutEffect(()=>{
    const el = listRef.current?.querySelector<HTMLElement>(".sg-current");
    if (el && el.clientHeight < (listRef.current?.clientHeight ?? 0)) el.scrollIntoView({block:"nearest"});
  },[layout,currentId]);
  useEffect(()=>{
    if (!menu) return;
    const close = (e:MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !(e.target as Element).closest(".evidence-dropdown")) setMenu(undefined);
    };
    const escape = (e:KeyboardEvent) => {if (e.key==="Escape") setMenu(undefined);};
    document.addEventListener("mousedown",close);
    document.addEventListener("keydown",escape);
    return ()=>{document.removeEventListener("mousedown",close); document.removeEventListener("keydown",escape);};
  },[menu]);
  const open = (e:React.MouseEvent,kind:string,row?:Row) => {
    e.stopPropagation(); if(row) focus(row); setName(""); setFrom("");
    setMenu({rect:e.currentTarget.getBoundingClientRect(),kind,row});
  };
  const error = (e:unknown)=>toast(e instanceof Error ? e.message : String(e),true);
  const changeCodes = async (items:Row[], change:(ids:string[])=>string[]) => {
    if (busy) return;
    const changes = items.flatMap(({c})=>{
      const after = [...new Set(change(c.code_ids))];
      return JSON.stringify(after) === JSON.stringify(c.code_ids) ? [] :
        [{coding_id:c.coding_id,before:c.code_ids,after}];
    });
    setMenu(undefined);
    if (!changes.length) return;
    setBusy(true);
    try {
      await api.changeCodingCodes(slug,changes);
      onUndo({label:__t("k1087"),undo:async()=>{
        await api.changeCodingCodes(slug,changes.map(({coding_id,before,after})=>({coding_id,before:after,after:before})));
        await refresh();
      }});
      if (items.length>1) toast(__t("k1088")+changes.length+__t("k1089"));
      setChecked([]);
      await refresh();
    } catch (e) {error(e);} finally {setBusy(false);}
  };
  const editRow = (row:Row, rect:DOMRect, anchor?:HTMLElement) => {
    setMenu(undefined); focus(row);
    edit(row.c.source_id,row.q.target,row.q.quotation_id,row.c.code_ids,row.c.memo,rect,row.c,row.q,anchor);
  };
  const batch = (id:string) => {
    if (menu?.kind === "replace" && !from) {setFrom(id);setName("");return;}
    void changeCodes(selected, ids=>menu?.kind==="remove" ? ids.filter(i=>i!==id) :
      menu?.kind==="replace" ? ids.map(i=>i===from?id:i) : [...ids,id]);
  };
  const rename = async () => {
    const code = codeMap.get(filter.codes[0]);
    if (!code || !name.trim() || busy) return;
    setBusy(true);
    try {
      await api.patchCode(slug,code.code_id,{name:name.trim()});
      onUndo({label:__t("k1090"),undo:async()=>{await api.patchCode(slug,code.code_id,{name:code.name});await refresh();}});
      setMenu(undefined); await refresh();
    } catch (e) {error(e);} finally {setBusy(false);}
  };

  const tag = (code:CodeNode,pressed:boolean,click:()=>void) => <button key={code.code_id} className="segment-tag"
    aria-pressed={pressed} title={code.definition || code.name} onClick={e=>{e.stopPropagation();click();}}>
    <span className="code-dot" style={{background:code.color}}/>{code.name}
  </button>;
  const check = (row:Row) => <input type="checkbox" aria-label={__t("k1091")+row.source.title+" "+position(row)}
    checked={checked.includes(row.c.coding_id)} onClick={e=>e.stopPropagation()}
    onChange={()=>setChecked(toggle(checked,row.c.coding_id))}/>;
  const more = (r:Row) => <button className="sg-more" aria-label={__t("k1092")} onClick={e=>open(e,"row",r)}>•••</button>;
  const passage = (r:Row,context:boolean) => <div className="sg-passage"
    title={compare ? undefined : context ? __t("k1093") : __t("k1094")}
    onClick={e=>{
      if (compare || (e.target as Element).closest("button,a") || window.getSelection()?.toString()) return;
      setExpanded(ids=>toggle(ids,r.c.coding_id));
    }}>
    <SegmentPassage slug={slug} quote={r.q} context={context} rangeText={r.loc?.excerpt}
      onSelect={(target,rect)=>{focus(r);edit(r.c.source_id,target,null,[],"",rect);}} onError={error}/>
    {showNotes && r.c.memo && <button className="sg-note" onClick={e=>{e.stopPropagation();editRow(r,e.currentTarget.getBoundingClientRect(),e.currentTarget);}}>{r.c.memo}</button>}
  </div>;
  const selectAll = <input type="checkbox" aria-label={__t("k1095")} disabled={!rows.length}
    ref={el=>{if(el) el.indeterminate=selected.length>0 && selected.length<rows.length;}}
    checked={!!rows.length && selected.length===rows.length}
    onChange={e=>setChecked(e.target.checked ? rows.map(r=>r.c.coding_id) : [])}/>;
  const codeFilter = (id:string)=>update({codes:toggle(filter.codes,id)});
  const rowMenu = menu?.row;
  const targetChoices = menu?.kind === "remove" || menu?.kind === "replace" && !from;
  const steps = <>
    <button aria-label={__t("k1096")} title={__t("k1097")} disabled={!index} onClick={()=>focus(rows[index-1])}>‹</button>
    <button aria-label={__t("k1098")} title={__t("k1099")} disabled={index>=rows.length-1} onClick={()=>focus(rows[index+1])}>›</button>
  </>;
  return <div className="sg-shell">
    <aside className="sg-facets">
      <section><h3>{__t("k0337")}</h3>{sources.map(s=><button key={s.source_id}
        aria-pressed={filter.file===s.source_id} onClick={()=>update({file:filter.file===s.source_id?"":s.source_id})}>
        <span title={s.title}>{s.title}</span><small>{s.coding_count}</small>
      </button>)}</section>
      <section><h3>{__t("k0944")}</h3>{usable.map(code=><button key={code.code_id} title={code.definition || code.name}
        aria-pressed={filter.codes.includes(code.code_id)} onClick={()=>codeFilter(code.code_id)}>
        <i className="code-dot" style={{background:code.color}}/><span>{code.name}</span>
        <small>{counts.get(code.code_id) ?? 0}</small>
      </button>)}</section>
    </aside>
    <div className="sg-main">
      <div className="sg-tools">
        <div className="sheet-view-tabs">{["table","compare"].map(mode=>
          <button key={mode} className={"sheet-view-tab"+(layout===mode?" active":"")} aria-pressed={layout===mode}
            data-testid={mode==="table"?"sheet-layout-peek":"sheet-layout-split"} onClick={()=>{
              localStorage.setItem("tc.segmentLayout",mode);setLayout(mode);
            }}>{mode==="table"?__t("k0959"):__t("k1100")}</button>)}</div>
        <span className="sg-muted">{rows.length}</span>
        {!compare && rows.length>1 && <div className="sg-steps">{steps}</div>}
        <input className="flat-input sg-query" type="search" placeholder={__t("k1101")} value={filter.text}
          onChange={e=>update({text:e.target.value})}/>
        <button className="flat-btn" onClick={e=>open(e,"filter")}>{__t("k1102")}</button>
        <button className="sg-more" aria-label={__t("k1103")} onClick={e=>open(e,"display")}>•••</button>
      </div>
      {!!filtered && <div className="sg-filters">
        {!!filter.codes.length && <select aria-label={__t("k1104")} className="flat-select" value={filter.logic} onChange={e=>update({logic:e.target.value})}>
          <option value="any">{__t("k1105")}</option><option value="all">{__t("k1106")}</option><option value="none">{__t("k1107")}</option>
        </select>}
        {filter.codes.map(id=>codeMap.has(id)&&tag(codeMap.get(id)!,true,()=>codeFilter(id)))}
        {filter.file && <button onClick={()=>update({file:""})}>{sources.find(s=>s.source_id===filter.file)?.title} ×</button>}
        {filter.group && <button onClick={()=>update({group:""})}>{filter.group} ×</button>}
        {filter.harness && <button onClick={()=>update({harness:""})}>{filter.harness} ×</button>}
        {filter.field!=="both" && <button onClick={()=>update({field:"both"})}>{filter.field==="text"?__t("k1108"):__t("k0317")} ×</button>}
        {filter.memo && <button onClick={()=>update({memo:false})}>{__t("k1109")}</button>}
        {filter.uncoded && <button onClick={()=>update({uncoded:false})}>{__t("k1110")}</button>}
        <button className="sg-muted" onClick={()=>update(initialFilters)}>{__t("k0493")}</button>
      </div>}
      {selected.length>0 && <div className="sg-batch">
        {__t("k0461")} {selected.length}
        <button onClick={e=>open(e,"add")}>{__t("k1111")}</button>
        <button disabled={!touched.size} onClick={e=>open(e,"replace")}>{__t("k1112")}</button>
        <button disabled={!touched.size} onClick={e=>open(e,"remove")}>{__t("k0393")}</button>
        <button onClick={()=>setChecked([])}>{__t("k1113")}</button>
      </div>}
      {!cur ? <div className="sg-empty">{__t("k1114")}</div> :
        <div className={"sg-body"+(compare?" sg-compare":"")} data-testid="sheet-codings-table">
          <div className="sg-list" ref={listRef}>
            <div className="sg-row sg-heading">{selectAll}<span>{__t("k1115")}</span>{!compare && <><span>{__t("k0324")}</span><span>{__t("k0944")}</span></>}</div>
            {rows.map(r=>{
              const {c,source}=r;
              return <div key={c.coding_id} data-testid={"sheet-coding-row-"+c.coding_id}
                className={"sg-row"+(currentId===c.coding_id?" sg-current":"")+(checked.includes(c.coding_id)?" sg-selected":"")}
                onClick={()=>focus(r)}>
                {check(r)}
                <button className="sg-by" title={compare ? source.title : __t("k1116")} onClick={()=>{
                  if (!compare) setExpanded(toggle(expanded,c.coding_id));
                }}>{source.title}<span>{position(r)}</span></button>
                {compare ? <div className="sg-summary">{excerpt(r.q,r.loc?.excerpt)}</div> :
                  <>{passage(r,expanded.includes(c.coding_id))}
                    <button className="sg-edit-codes" title={__t("k1117")} onClick={e=>{
                      e.stopPropagation();editRow(r,e.currentTarget.getBoundingClientRect(),e.currentTarget);
                    }}>
                      {c.code_ids.map(id=><span className="sg-chip" key={id}><i className="code-dot" style={{background:codeMap.get(id)?.color}}/>{codeMap.get(id)?.name ?? id}</span>)}
                      {!c.code_ids.length && <span className="sg-muted">{__t("k1111")}</span>}
                    </button>
                    {more(r)}
                  </>}
              </div>;
            })}
          </div>
          {compare && <article className="sg-review" key={cur.c.coding_id} data-testid="sheet-detail-split">
            <div className="sg-nav">
              <button title={__t("k0311")} onClick={()=>jump(cur.c.source_id,{quotationId:cur.q.quotation_id})}>
                {cur.source.title} {position(cur)} ↗
              </button>
              {steps}
              {more(cur)}
            </div>
            {passage(cur,true)}
            <div className="sg-direct">
              <button className="flat-btn" onClick={e=>{e.stopPropagation();editRow(cur,e.currentTarget.getBoundingClientRect(),e.currentTarget);}}>{__t("k1072")}</button>
              {usable.filter(c=>c.is_codable!==false).map(c=>tag(c,cur.c.code_ids.includes(c.code_id),
                ()=>void changeCodes([cur],ids=>toggle(ids,c.code_id))))}
            </div>
          </article>}
        </div>}
    </div>
    {menu && createPortal(<div ref={menuRef} className={"sg-menu sg-"+menu.kind+"-menu"} onClick={e=>e.stopPropagation()}
      style={{right:Math.max(8,window.innerWidth-menu.rect.right),...(menu.rect.top>window.innerHeight*.55
        ? {bottom:window.innerHeight-menu.rect.top+5,maxHeight:menu.rect.top-16}
        : {top:menu.rect.bottom+5,maxHeight:window.innerHeight-menu.rect.bottom-16})}}>
      {rowMenu ? <>
        <button onClick={()=>editRow(rowMenu,menu.rect)}>{__t("k1117")}</button>
        <button onClick={()=>{focus(rowMenu);setMenu(undefined);jump(rowMenu.c.source_id,{quotationId:rowMenu.q.quotation_id});}}>{__t("k0311")}</button>
        <div className="sg-menu-sep" role="separator" />
        <SourceEvidence sourceId={rowMenu.c.source_id}><EvidenceActions menu quote={rowMenu.q} coding={rowMenu.c} close={()=>setMenu(undefined)}/></SourceEvidence>
      </> : menu.kind==="filter" ? <>
        <select className="flat-select" value={filter.file} onChange={e=>update({file:e.target.value})}>
          <option value="">{__t("k1118")}</option>{sources.map(s=><option value={s.source_id} key={s.source_id}>{s.title}</option>)}
        </select>
        {!!groups.length && <select className="flat-select" value={filter.group} onChange={e=>update({group:e.target.value})}>
          <option value="">{__t("k1119")}</option>{groups.map(g=><option key={g}>{g}</option>)}
        </select>}
        {harnesses.length>1 && <select className="flat-select" value={filter.harness} onChange={e=>update({harness:e.target.value})}>
          <option value="">{__t("k0334")}</option>{harnesses.map(h=><option key={h}>{h}</option>)}
        </select>}
        <select className="flat-select" value={filter.field} onChange={e=>update({field:e.target.value})}>
          <option value="both">{__t("k1120")}</option><option value="text">{__t("k1108")}</option><option value="memo">{__t("k0317")}</option>
        </select>
        <label><input type="checkbox" checked={filter.memo} onChange={e=>update({memo:e.target.checked})}/> {__t("k1121")}</label>
        <label><input type="checkbox" checked={filter.uncoded} onChange={e=>update({uncoded:e.target.checked})}/> {__t("k1049")}</label>
        <div className="sg-filters">{usable.map(c=>tag(c,filter.codes.includes(c.code_id),()=>codeFilter(c.code_id)))}</div>
        <button onClick={()=>update(initialFilters)}>{__t("k0891")}</button>
      </> : menu.kind==="display" ? <>
        <button onClick={()=>{setShowNotes(!showNotes);setMenu(undefined);}}>{showNotes?__t("k1122"):__t("k1123")} Memo</button>
        <button onClick={()=>{update(initialFilters);setMenu(undefined);}}>{__t("k0891")}</button>
        {filter.codes.length===1 && <button onClick={()=>{setMenu({...menu,kind:"rename"});setName(codeMap.get(filter.codes[0])?.name||"");}}>{__t("k1124")}</button>}
      </> : menu.kind==="rename" ? <>
        <strong>{__t("k1125")}</strong>
        <input className="flat-input" autoFocus value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing) void rename();}}/>
        <button className="flat-btn primary" onClick={()=>void rename()}>{__t("k0250")}</button>
      </> : <>
        <strong>{menu.kind==="add"?__t("k0833"):menu.kind==="remove"?__t("k1126"):from?codeMap.get(from)?.name+" →":__t("k1127")}</strong>
        <input type="search" className="flat-input" autoFocus placeholder={__t("k1128")} value={name} onChange={e=>setName(e.target.value)}/>
        {usable.filter(c=>(targetChoices?touched.has(c.code_id):c.is_codable!==false && c.code_id!==from) &&
          c.name.toLowerCase().includes(name.trim().toLowerCase())).map(c=><button key={c.code_id} onClick={()=>batch(c.code_id)}>
          <span className="code-dot" style={{background:c.color}}/> {c.name}</button>)}
        {menu.kind==="add" && name.trim() && !usable.some(c=>c.name===name.trim()) &&
          <button onClick={()=>void api.addCode(slug,{name:name.trim()}).then(c=>batch(c.code_id)).catch(error)}>{__t("k1129")}</button>}
      </>}
    </div>,document.body)}
  </div>;
}
