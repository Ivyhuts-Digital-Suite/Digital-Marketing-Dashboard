/** CRM vocabulary shared by the API and the web app. */

export const CONTACT_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED', 'MERGED', 'ANONYMIZED'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const COMPANY_STATUSES = ['ACTIVE', 'ARCHIVED', 'MERGED'] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

export const COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-500', '501-1000', '1001-5000', '5001+'] as const;
export type CompanySize = (typeof COMPANY_SIZES)[number];

export const REVENUE_RANGES = ['<1M', '1M-10M', '10M-50M', '50M-100M', '100M-500M', '500M-1B', '1B+'] as const;
export type RevenueRange = (typeof REVENUE_RANGES)[number];

export const STAGE_CATEGORIES = ['OPEN', 'WON', 'LOST'] as const;
export type StageCategory = (typeof STAGE_CATEGORIES)[number];

export const DEAL_STATUSES = ['OPEN', 'WON', 'LOST'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const DEAL_SOURCE_TYPES = ['LEAD', 'MANUAL', 'EXISTING_CUSTOMER', 'REFERRAL', 'PARTNER', 'OUTBOUND', 'OTHER'] as const;
export type DealSourceType = (typeof DEAL_SOURCE_TYPES)[number];

export const DEAL_SOURCE_LABELS: Record<DealSourceType, string> = {
  LEAD: 'Lead',
  MANUAL: 'Manual',
  EXISTING_CUSTOMER: 'Existing customer',
  REFERRAL: 'Referral',
  PARTNER: 'Partner',
  OUTBOUND: 'Outbound',
  OTHER: 'Other',
};

export const TASK_TYPES = ['CALL', 'EMAIL_FOLLOW_UP', 'MEETING_PREP', 'FOLLOW_UP', 'GENERAL'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  CALL: 'Call',
  EMAIL_FOLLOW_UP: 'Email follow-up',
  MEETING_PREP: 'Meeting preparation',
  FOLLOW_UP: 'Follow-up',
  GENERAL: 'General task',
};

export const TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const MEETING_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

export const NOTE_VISIBILITIES = ['RECORD', 'PRIVATE'] as const;
export type NoteVisibility = (typeof NOTE_VISIBILITIES)[number];

/** Record types a note, task, activity or share can point to. */
export const CRM_RECORD_TYPES = ['lead', 'contact', 'company', 'deal'] as const;
export type CrmRecordType = (typeof CRM_RECORD_TYPES)[number];

export const CRM_ACTIVITY_TYPES = [
  'LEAD_CREATED',
  'LEAD_CONVERTED',
  'CONTACT_CREATED',
  'CONTACT_UPDATED',
  'CONTACTS_MERGED',
  'CONTACT_ANONYMIZED',
  'COMPANY_CREATED',
  'COMPANY_UPDATED',
  'COMPANIES_MERGED',
  'DEAL_CREATED',
  'DEAL_UPDATED',
  'DEAL_STAGE_CHANGED',
  'DEAL_WON',
  'DEAL_LOST',
  'DEAL_REOPENED',
  'TASK_CREATED',
  'TASK_COMPLETED',
  'TASK_REASSIGNED',
  'MEETING_SCHEDULED',
  'MEETING_COMPLETED',
  'MEETING_CANCELLED',
  'NOTE_ADDED',
  'RECORD_ASSIGNED',
] as const;
export type CrmActivityType = (typeof CRM_ACTIVITY_TYPES)[number];

/** Domains of free mailbox providers: an email there says nothing about the person's company. */
export const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'ymail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk',
  'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'web.de',
  'yandex.com', 'yandex.ru', 'mail.ru', 'zoho.com', 'rediffmail.com', 'qq.com', '163.com',
]);

export const CRM_LIMITS = {
  name: 200,
  title: 200,
  description: 5000,
  note: 10_000,
  tags: 20,
  tag: 40,
  emails: 5,
  phones: 5,
  customFields: 30,
  lostReason: 500,
  sharedWith: 20,
} as const;
