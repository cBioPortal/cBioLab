"use client";
// The study chooser's "Data type" filter, as cBioPortal's query page has it (DataTypeFilter.tsx):
// "Data type" with "k / n" once some are ticked, and under it "Filter studies with selected data
// types" over a row per data type some study has — its name, the studies listed that have it and
// their samples — greyed when no listed study has it. Ticking several keeps the studies that have
// them all. The rules are lib/data-type-filter.ts's.
import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../_ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../_ui/dropdown-menu";
import { dataTypeCounts, offeredDataTypes, type DataTypeId, type Typed } from "../../lib/data-type-filter.ts";
import { cn } from "../../lib/cn";

const COLS = "grid w-full grid-cols-[minmax(0,1fr)_4rem_5rem] gap-2";

export function DataTypeFilter({ all, shown, checked, onChecked }: {
  /** every study, which says which data types are offered and in what order */
  all: Typed[];
  /** the studies listed now, which the counts count */
  shown: Typed[];
  checked: DataTypeId[];
  onChecked: (ids: DataTypeId[]) => void;
}) {
  const offered = useMemo(() => offeredDataTypes(all), [all]);
  const rows = dataTypeCounts(offered, shown, all);
  const greyed = rows.some((r) => !r.studies && !r.samples && !checked.includes(r.id));
  const toggle = (id: DataTypeId) => onChecked(checked.includes(id) ? checked.filter((x) => x !== id) : [...checked, id]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className={cn("datatypefilter h-8 gap-1.5 font-normal", checked.length > 0 && "border-primary text-accent-foreground")}
          data-tip="show only studies that hold each data type ticked">
          Data type{checked.length > 0 && <span className="tabular-nums">{checked.length} / {offered.length}</span>}<ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[26rem] max-w-[90vw]" aria-label="data types">
        <DropdownMenuLabel className="font-normal">Filter studies with selected data types</DropdownMenuLabel>
        {!offered.length ? <DropdownMenuItem disabled>No study here records a data type</DropdownMenuItem> : <>
          <div className={cn(COLS, "px-2 pb-1 pl-8 text-xs font-semibold text-muted-foreground")} aria-hidden="true">
            <span>Data type</span><span className="text-right">Studies</span><span className="text-right">Samples</span>
          </div>
          {rows.map((r) => {
            const zero = !r.studies && !r.samples && !checked.includes(r.id);
            return (
              // stays open, so several can be ticked in one go
              <DropdownMenuCheckboxItem key={r.id} checked={checked.includes(r.id)} disabled={zero} data-type={r.id}
                onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggle(r.id)}>
                <span className={COLS}>
                  <span className="truncate">{r.name}</span>
                  <span className="text-right text-muted-foreground tabular-nums">{r.studies}</span>
                  <span className="text-right text-muted-foreground tabular-nums">{r.samples}</span>
                </span>
              </DropdownMenuCheckboxItem>
            );
          })}
          {greyed && <p className="m-0 px-2 pt-1 text-xs text-muted-foreground">Greyed: no study listed has it.</p>}
        </>}
        {checked.length > 0 && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onChecked([])}>clear data types</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
