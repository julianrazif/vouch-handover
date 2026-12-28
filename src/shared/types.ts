export type HandoverPriority = 'act' | 'pending' | 'fyi';

export type HandoverState =
  | 'still_open'
  | 'newly_resolved'
  | 'new_tonight'
  | 'resolved_earlier';

export interface HotelInfo {
  id: string;
  name: string;
  timezone: string;
  rooms?: number;
}

export interface RawEvent {
  id: string;
  timestamp: string;
  type: string;
  room: string | null;
  guest: string | null;
  description: string;
  status: string;
}

export interface HandoverRequest {
  hotel: HotelInfo;
  events: RawEvent[];
  proseText: string;
  morningDate: string;
}

export interface HandoverItem {
  text: string;
  priority: HandoverPriority;
  state: HandoverState;
  refs: string[];
}

export interface SourceEntry {
  text: string;
  kind?: 'event' | 'prose';
  timestamp?: string | null;
  room?: string | null;
  guest?: string | null;
  shiftMorning?: string | null;
}

export interface HandoverMeta {
  hotelId: string;
  hotelName: string;
  timezone: string;
  shiftCutoff: string;
  includedEvents: number;
  excludedFutureEvents: number;
  proseChunks: number;
  excludedFutureProseChunks: number;
  model?: string;
  durationMs: number;
}

export interface HandoverResponse {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, SourceEntry>;
  warnings: string[];
  meta?: HandoverMeta;
}
