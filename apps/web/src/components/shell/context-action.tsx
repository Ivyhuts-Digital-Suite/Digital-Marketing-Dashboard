'use client';

import { Bot, FilePlus2, PenSquare, UserPlus } from 'lucide-react';
import { usePathname } from 'next/navigation';
import type { Permission } from '@mp/shared';
import { ButtonLink } from '@/components/ui/button';
import { useWorkspace } from '@/lib/session';

interface ContextAction {
  match: (pathname: string) => boolean;
  label: string;
  href: string;
  icon: typeof Bot;
  permission?: Permission;
}

/** The header's primary action follows the area the member is working in. Only real, existing routes. */
const ACTIONS: ContextAction[] = [
  { match: (p) => p.startsWith('/content-studio/briefs'), label: 'New brief', href: '/content-studio/briefs/new', icon: FilePlus2, permission: 'content:create' as Permission },
  { match: (p) => p.startsWith('/content-studio'), label: 'Create content', href: '/content-studio/create', icon: PenSquare, permission: 'content:create' as Permission },
  { match: (p) => p.startsWith('/crm'), label: 'New lead', href: '/crm/leads/new', icon: UserPlus, permission: 'leads:create' as Permission },
  { match: () => true, label: 'Ask the assistant', href: '/assistant', icon: Bot, permission: 'ai:use' as Permission },
];

export function ContextActionButton() {
  const pathname = usePathname();
  const { can } = useWorkspace();
  if (pathname.startsWith('/intelligence/chat') || pathname.startsWith('/assistant')) return null;
  const action = ACTIONS.find((a) => a.match(pathname) && (!a.permission || can(a.permission)));
  if (!action) return null;
  return (
    <ButtonLink href={action.href} size="sm" className="hidden sm:inline-flex">
      <action.icon className="size-4" aria-hidden />
      {action.label}
    </ButtonLink>
  );
}
