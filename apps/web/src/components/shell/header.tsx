"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, ChevronRight, LogOut, Menu, Settings } from "lucide-react";
import { apiRequest } from "@/lib/api-client";
import { matchNavItem } from "@/lib/navigation";
import { STAGE_BY_ID, stageForPath } from "@/lib/workflow";
import { useWorkspace } from "@/lib/session";
import { Avatar } from "@/components/ui/primitives";
import { MenuItem, MenuSeparator, PopoverMenu } from "@/components/ui/menu";
import { EmptyState } from "@/components/ui/states";
import {
  AlertsPopoverContent,
  useOpenAlertCount,
} from "@/features/analytics/alerts";
import { ThemeToggle } from "./theme";
import { ContextActionButton } from "./context-action";
import { GlobalSearch } from "./global-search";
import { OrganizationSwitcher } from "./organization-switcher";
import { TaskReminders, useReminderCount } from "@/features/crm/reminders";

function Breadcrumbs() {
  const pathname = usePathname();
  const match = matchNavItem(pathname);
  const stage = stageForPath(pathname);
  const crumbs = [
    stage ? "Marketing Workflow" : match?.section,
    stage && match?.item.href !== "/approvals" ? STAGE_BY_ID[stage].title : undefined,
    match?.item.href === "/workflow" ? undefined : match?.item.title,
  ].filter(Boolean) as string[];
  const stageCrumbs = pathname.startsWith("/workflow/") && stage ? ["Marketing Workflow", STAGE_BY_ID[stage].title] : crumbs;

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-sm">
        {stageCrumbs.map((crumb, index) => {
          const last = index === stageCrumbs.length - 1;
          return (
            <li
              key={`${crumb}-${index}`}
              className={
                last ? "min-w-0" : "hidden min-w-0 items-center gap-1.5 sm:flex"
              }
            >
              <span
                className={
                  last
                    ? "block truncate font-medium text-foreground"
                    : "truncate text-muted"
                }
                aria-current={last ? "page" : undefined}
              >
                {crumb}
              </span>
              {!last && (
                <ChevronRight
                  className="size-3.5 shrink-0 text-subtle"
                  aria-hidden
                />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Notifications() {
  const { can } = useWorkspace();
  const canSeeAlerts = can("campaigns:read");
  const openAlerts = useOpenAlertCount(canSeeAlerts);
  const reminders = useReminderCount();
  const badge = openAlerts + reminders;
  const label = [
    openAlerts && `${openAlerts} open alert${openAlerts === 1 ? "" : "s"}`,
    reminders && `${reminders} task reminder${reminders === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <PopoverMenu
      label="Notifications"
      role="dialog"
      className="w-80"
      trigger={(props) => (
        <button
          type="button"
          {...props}
          aria-label={label ? `Notifications, ${label}` : "Notifications"}
          className="relative inline-flex size-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
        >
          <Bell className="size-4" />
          {badge > 0 && (
            <span
              className="absolute right-1 top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-4 text-white"
              aria-hidden
            >
              {badge > 9 ? "9+" : badge}
            </span>
          )}
        </button>
      )}
    >
      {(close) => (
        <>
          <TaskReminders onNavigate={close} />
          {canSeeAlerts ? (
            <AlertsPopoverContent onNavigate={close} />
          ) : can("tasks:read") ? null : (
            <div>
              <p className="border-b border-border px-3 py-2.5 text-sm font-semibold text-foreground">
                Notifications
              </p>
              <EmptyState
                icon={Bell}
                title="You're all caught up"
                description="Your role does not include campaign performance alerts."
                className="py-8"
              />
            </div>
          )}
        </>
      )}
    </PopoverMenu>
  );
}

function UserMenu() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { session } = useWorkspace();
  const { user } = session;

  const signOut = async () => {
    await apiRequest("/auth/logout", { method: "POST" }).catch(() => undefined);
    queryClient.clear();
    router.replace("/login");
  };

  return (
    <PopoverMenu
      label="Account"
      trigger={(props) => (
        <button
          type="button"
          {...props}
          aria-label="Open account menu"
          className="flex items-center rounded-full p-0.5 transition-colors hover:bg-surface-hover"
        >
          <Avatar name={user.name} />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="px-2.5 py-2">
            <p className="truncate text-sm font-medium text-foreground">
              {user.name}
            </p>
            <p className="truncate text-xs text-muted">{user.email}</p>
          </div>
          <MenuSeparator />
          <MenuItem
            onSelect={() => {
              close();
              router.push("/workspace/settings#profile");
            }}
          >
            <Settings className="size-4 text-muted" aria-hidden />
            Profile & security
          </MenuItem>
          <MenuItem danger onSelect={signOut}>
            <LogOut className="size-4" aria-hidden />
            Sign out
          </MenuItem>
        </>
      )}
    </PopoverMenu>
  );
}

export function Header({ onOpenNavigation }: { onOpenNavigation: () => void }) {
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface/85 px-4 backdrop-blur sm:px-6">
      <button
        type="button"
        onClick={onOpenNavigation}
        className="-ml-1 inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-hover lg:hidden"
        aria-label="Open navigation"
      >
        <Menu className="size-5" />
      </button>
      <OrganizationSwitcher />
      <div className="min-w-0 flex-1">
        <Breadcrumbs />
      </div>
      <div className="flex items-center gap-1.5">
        <GlobalSearch />
        <ContextActionButton />
        <ThemeToggle />
        <Notifications />
        <UserMenu />
      </div>
    </header>
  );
}

export function SkipLink() {
  return (
    <Link
      href="#main"
      className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
    >
      Skip to content
    </Link>
  );
}
