"use client";

import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ToPackCompany } from "@/hooks/use-to-pack-companies";
import { COMPANIES_BUTTON, LAST_COMPANY_STAYS } from "@/lib/workbench/to-pack-copy";

/**
 * THE COMPANIES BUTTON (facelift F3 S1R-a2; spec §15.10; plan A2-6, REV 2.1
 * FV-7, FV-9). Presentational: props only, no reads, no storage. The To pack
 * header renders it beside Find any order (never while Find any order is on),
 * and the choice it reports goes to `useToPackCompanies().setChosen`.
 *
 *   - Rendered only with 2 or more memberships: with one, there is nothing to
 *     choose.
 *   - One checkbox per company, in the list's (name) order, checked when it
 *     is chosen. The last checked box is disabled, with `aria-description`
 *     "At least one company stays chosen.", so the choice is never empty.
 *   - Each change closes the menu (the Radix default), so each change is one
 *     read; the new choice is a new query key, so it never shows another
 *     choice's rows (FV-7).
 */
export function CompanyChooser({
  companies,
  chosen,
  onChange,
}: {
  /** The user's memberships, in the order to list them. */
  companies: readonly ToPackCompany[];
  /** The ids checked now. */
  chosen: readonly string[];
  /** The ids checked after a change. */
  onChange: (ids: string[]) => void;
}) {
  if (companies.length < 2) return null;
  const checked = new Set(chosen);
  const checkedCount = companies.filter((company) => checked.has(company.id)).length;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="shrink-0">
          {COMPANIES_BUTTON}
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {companies.map((company) => {
          const isChecked = checked.has(company.id);
          const isLast = isChecked && checkedCount === 1;
          return (
            <DropdownMenuCheckboxItem
              key={company.id}
              checked={isChecked}
              disabled={isLast}
              aria-description={isLast ? LAST_COMPANY_STAYS : undefined}
              onCheckedChange={(next) => {
                const ids = companies
                  .filter((c) => (c.id === company.id ? next === true : checked.has(c.id)))
                  .map((c) => c.id);
                // A belt under the disabled box: a choice is never empty.
                if (ids.length > 0) onChange(ids);
              }}
            >
              {company.name}
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
