"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { GeneralTab } from "./general-tab";
import { BrandTab } from "./brand-tab";
import { MembersTab } from "./members-tab";
import { BillingTab } from "./billing-tab";
import { ExtensionTab } from "./extension-tab";
import { ClientsTab } from "@/components/agency/clients-tab";
import { PoliciesTab } from "@/components/agency/policies-tab";

const TABS = [
  { id: "general", label: "General" },
  { id: "brand", label: "Brand kit" },
  { id: "members", label: "Members" },
  { id: "clients", label: "Clients" },
  { id: "policies", label: "Policies" },
  { id: "billing", label: "Billing" },
  { id: "extension", label: "Extension" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export function SettingsView() {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = sp.get("tab");
  const tab: TabId = TABS.some((t) => t.id === raw) ? (raw as TabId) : "general";

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <PageHeader title="Settings" description="Workspace, brand kit, people, clients, policies, billing and the browser extension." />
      <div role="tablist" aria-label="Settings sections" className="mt-6 flex gap-1 overflow-x-auto border-b">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            data-testid={`tab-${t.id}`}
            onClick={() => router.replace(`${pathname}?tab=${t.id}`, { scroll: false })}
            className={cn(
              "-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm transition-colors",
              tab === t.id ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="py-6">
        {tab === "general" && <GeneralTab />}
        {tab === "brand" && <BrandTab />}
        {tab === "members" && <MembersTab />}
        {tab === "clients" && <ClientsTab />}
        {tab === "policies" && <PoliciesTab />}
        {tab === "billing" && <BillingTab />}
        {tab === "extension" && <ExtensionTab />}
      </div>
    </div>
  );
}
