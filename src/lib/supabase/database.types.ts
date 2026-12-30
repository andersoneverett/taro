
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "audit_log": {
                  Row: {
                    "action": string,"actor_user_id": string | null,"created_at": string,"id": string,"metadata": NonNullable<Json>,"org_id": string | null,"target_id": string | null,"target_type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_user_id"?: string | null,"created_at"?: string,"id"?: string,"metadata"?: NonNullable<Json>,"org_id"?: string | null,"target_id"?: string | null,"target_type": string
                  }
                  Update: {
                    "action"?: string,"actor_user_id"?: string | null,"created_at"?: string,"id"?: string,"metadata"?: NonNullable<Json>,"org_id"?: string | null,"target_id"?: string | null,"target_type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "audit_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"broadcast_emails": {
                  Row: {
                    "audience_type": string,"body_markdown": string,"bounced_count": number,"cancelled_at": string | null,"complained_count": number,"completed_at": string | null,"created_at": string,"created_by_user_id": string | null,"cta_label": string | null,"cta_url": string | null,"event_id": string | null,"event_rsvp_scope": string | null,"failed_count": number,"id": string,"org_id": string,"preview_text": string | null,"queued_at": string | null,"queued_by_user_id": string | null,"recipient_snapshot_count": number,"requires_financial_access": boolean,"segment_id": string | null,"sent_count": number,"status": string,"subject": string,"suppressed_count": number,"title": string,"unknown_count": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "audience_type": string,"body_markdown": string,"bounced_count"?: number,"cancelled_at"?: string | null,"complained_count"?: number,"completed_at"?: string | null,"created_at"?: string,"created_by_user_id"?: string | null,"cta_label"?: string | null,"cta_url"?: string | null,"event_id"?: string | null,"event_rsvp_scope"?: string | null,"failed_count"?: number,"id"?: string,"org_id": string,"preview_text"?: string | null,"queued_at"?: string | null,"queued_by_user_id"?: string | null,"recipient_snapshot_count"?: number,"requires_financial_access"?: boolean,"segment_id"?: string | null,"sent_count"?: number,"status"?: string,"subject": string,"suppressed_count"?: number,"title": string,"unknown_count"?: number,"updated_at"?: string
                  }
                  Update: {
                    "audience_type"?: string,"body_markdown"?: string,"bounced_count"?: number,"cancelled_at"?: string | null,"complained_count"?: number,"completed_at"?: string | null,"created_at"?: string,"created_by_user_id"?: string | null,"cta_label"?: string | null,"cta_url"?: string | null,"event_id"?: string | null,"event_rsvp_scope"?: string | null,"failed_count"?: number,"id"?: string,"org_id"?: string,"preview_text"?: string | null,"queued_at"?: string | null,"queued_by_user_id"?: string | null,"recipient_snapshot_count"?: number,"requires_financial_access"?: boolean,"segment_id"?: string | null,"sent_count"?: number,"status"?: string,"subject"?: string,"suppressed_count"?: number,"title"?: string,"unknown_count"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "broadcast_emails_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "broadcast_emails_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "broadcast_emails_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "broadcast_emails_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "broadcast_emails_segment_id_org_id_fkey"
      columns: ["segment_id","org_id"]
isOneToOne: false
      referencedRelation: "saved_segments"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"broadcast_sends": {
                  Row: {
                    "attempt_count": number,"bounced_at": string | null,"broadcast_id": string,"claim_expires_at": string | null,"complained_at": string | null,"created_at": string,"id": string,"last_error": string | null,"next_attempt_at": string,"org_id": string,"payload_frozen_at": string | null,"person_id": string | null,"provider_message_id": string | null,"recipient_email_hash": string,"rendered_payload": Json | null,"sent_at": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"bounced_at"?: string | null,"broadcast_id": string,"claim_expires_at"?: string | null,"complained_at"?: string | null,"created_at"?: string,"id"?: string,"last_error"?: string | null,"next_attempt_at"?: string,"org_id": string,"payload_frozen_at"?: string | null,"person_id"?: string | null,"provider_message_id"?: string | null,"recipient_email_hash": string,"rendered_payload"?: Json | null,"sent_at"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "attempt_count"?: number,"bounced_at"?: string | null,"broadcast_id"?: string,"claim_expires_at"?: string | null,"complained_at"?: string | null,"created_at"?: string,"id"?: string,"last_error"?: string | null,"next_attempt_at"?: string,"org_id"?: string,"payload_frozen_at"?: string | null,"person_id"?: string | null,"provider_message_id"?: string | null,"recipient_email_hash"?: string,"rendered_payload"?: Json | null,"sent_at"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "broadcast_sends_broadcast_id_org_id_fkey"
      columns: ["broadcast_id","org_id"]
isOneToOne: false
      referencedRelation: "broadcast_emails"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "broadcast_sends_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "broadcast_sends_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "broadcast_sends_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"call_queue_items": {
                  Row: {
                    "attempt_count": number,"created_at": string,"id": string,"last_disposition": string | null,"lease_expires_at": string | null,"leased_by": string | null,"not_before": string | null,"org_id": string,"person_id": string,"session_id": string,"session_type": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"created_at"?: string,"id"?: string,"last_disposition"?: string | null,"lease_expires_at"?: string | null,"leased_by"?: string | null,"not_before"?: string | null,"org_id": string,"person_id": string,"session_id": string,"session_type": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "attempt_count"?: number,"created_at"?: string,"id"?: string,"last_disposition"?: string | null,"lease_expires_at"?: string | null,"leased_by"?: string | null,"not_before"?: string | null,"org_id"?: string,"person_id"?: string,"session_id"?: string,"session_type"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "call_queue_items_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_queue_items_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_queue_items_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "call_queue_items_session_id_org_id_session_type_fkey"
      columns: ["session_id","org_id","session_type"]
isOneToOne: false
      referencedRelation: "call_sessions"
      referencedColumns: ["id","org_id","session_type"]
    }
                  ]
                },"call_results": {
                  Row: {
                    "callback_at": string | null,"caller_person_id": string | null,"caller_user_id": string | null,"created_at": string,"disposition": string,"id": string,"idempotency_key": string,"notes": string,"org_id": string,"person_id": string,"pledge_amount_cents": number | null,"queue_item_id": string,"rsvp_shift_id": string | null,"script_version_id": string | null,"session_id": string,"session_type": string,"supporter_activity_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "callback_at"?: string | null,"caller_person_id"?: string | null,"caller_user_id"?: string | null,"created_at"?: string,"disposition": string,"id"?: string,"idempotency_key": string,"notes"?: string,"org_id": string,"person_id": string,"pledge_amount_cents"?: number | null,"queue_item_id": string,"rsvp_shift_id"?: string | null,"script_version_id"?: string | null,"session_id": string,"session_type": string,"supporter_activity_id"?: string | null
                  }
                  Update: {
                    "callback_at"?: string | null,"caller_person_id"?: string | null,"caller_user_id"?: string | null,"created_at"?: string,"disposition"?: string,"id"?: string,"idempotency_key"?: string,"notes"?: string,"org_id"?: string,"person_id"?: string,"pledge_amount_cents"?: number | null,"queue_item_id"?: string,"rsvp_shift_id"?: string | null,"script_version_id"?: string | null,"session_id"?: string,"session_type"?: string,"supporter_activity_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "call_results_caller_person_id_org_id_fkey"
      columns: ["caller_person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "call_results_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_results_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_results_queue_item_id_session_id_person_id_org_id_ses_fkey"
      columns: ["queue_item_id","session_id","person_id","org_id","session_type"]
isOneToOne: false
      referencedRelation: "call_queue_items"
      referencedColumns: ["id","session_id","person_id","org_id","session_type"]
    },{
      foreignKeyName: "call_results_rsvp_shift_id_org_id_fkey"
      columns: ["rsvp_shift_id","org_id"]
isOneToOne: false
      referencedRelation: "public_shifts"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "call_results_rsvp_shift_id_org_id_fkey"
      columns: ["rsvp_shift_id","org_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "call_results_script_version_id_org_id_session_type_fkey"
      columns: ["script_version_id","org_id","session_type"]
isOneToOne: false
      referencedRelation: "call_script_versions"
      referencedColumns: ["id","org_id","script_type"]
    },{
      foreignKeyName: "call_results_supporter_activity_id_org_id_fkey"
      columns: ["supporter_activity_id","org_id"]
isOneToOne: false
      referencedRelation: "supporter_activities"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"call_script_versions": {
                  Row: {
                    "body": string,"created_at": string,"created_by": string | null,"id": string,"org_id": string,"script_id": string,"script_type": string,"version_number": number
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"org_id": string,"script_id": string,"script_type": string,"version_number": number
                  }
                  Update: {
                    "body"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"org_id"?: string,"script_id"?: string,"script_type"?: string,"version_number"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "call_script_versions_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_script_versions_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_script_versions_script_id_org_id_script_type_fkey"
      columns: ["script_id","org_id","script_type"]
isOneToOne: false
      referencedRelation: "call_scripts"
      referencedColumns: ["id","org_id","script_type"]
    }
                  ]
                },"call_scripts": {
                  Row: {
                    "created_at": string,"created_by": string | null,"current_version_number": number,"id": string,"org_id": string,"script_type": string,"status": string,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"current_version_number"?: number,"id"?: string,"org_id": string,"script_type": string,"status"?: string,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"current_version_number"?: number,"id"?: string,"org_id"?: string,"script_type"?: string,"status"?: string,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "call_scripts_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_scripts_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"call_sessions": {
                  Row: {
                    "client_request_id": string | null,"closed_at": string | null,"created_at": string,"created_by": string | null,"id": string,"max_attempts": number,"org_id": string,"script_id": string | null,"session_type": string,"source_segment_id": string | null,"status": string,"target_event_id": string | null,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_request_id"?: string | null,"closed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"max_attempts"?: number,"org_id": string,"script_id"?: string | null,"session_type": string,"source_segment_id"?: string | null,"status"?: string,"target_event_id"?: string | null,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "client_request_id"?: string | null,"closed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"max_attempts"?: number,"org_id"?: string,"script_id"?: string | null,"session_type"?: string,"source_segment_id"?: string | null,"status"?: string,"target_event_id"?: string | null,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "call_sessions_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_sessions_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "call_sessions_script_id_org_id_session_type_fkey"
      columns: ["script_id","org_id","session_type"]
isOneToOne: false
      referencedRelation: "call_scripts"
      referencedColumns: ["id","org_id","script_type"]
    },{
      foreignKeyName: "call_sessions_source_segment_id_org_id_fkey"
      columns: ["source_segment_id","org_id"]
isOneToOne: false
      referencedRelation: "saved_segments"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "call_sessions_target_event_id_org_id_fkey"
      columns: ["target_event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "call_sessions_target_event_id_org_id_fkey"
      columns: ["target_event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"email_outbox": {
                  Row: {
                    "attempt_count": number,"claim_expires_at": string | null,"created_at": string,"event_id": string | null,"id": string,"kind": string,"last_error": string | null,"org_id": string,"payload": NonNullable<Json>,"payload_frozen_at": string | null,"person_id": string,"provider_message_id": string | null,"rendered_payload": Json | null,"sent_at": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"claim_expires_at"?: string | null,"created_at"?: string,"event_id"?: string | null,"id"?: string,"kind": string,"last_error"?: string | null,"org_id": string,"payload": NonNullable<Json>,"payload_frozen_at"?: string | null,"person_id": string,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"sent_at"?: string | null,"status"?: string
                  }
                  Update: {
                    "attempt_count"?: number,"claim_expires_at"?: string | null,"created_at"?: string,"event_id"?: string | null,"id"?: string,"kind"?: string,"last_error"?: string | null,"org_id"?: string,"payload"?: NonNullable<Json>,"payload_frozen_at"?: string | null,"person_id"?: string,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"sent_at"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "email_outbox_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "email_outbox_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "email_outbox_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_outbox_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_outbox_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"email_quota_global": {
                  Row: {
                    "broadcast_daily_pool": number,"global_daily_cap": number,"global_monthly_cap": number,"id": number,"transactional_reserve": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "broadcast_daily_pool"?: number,"global_daily_cap"?: number,"global_monthly_cap"?: number,"id": number,"transactional_reserve"?: number,"updated_at"?: string
                  }
                  Update: {
                    "broadcast_daily_pool"?: number,"global_daily_cap"?: number,"global_monthly_cap"?: number,"id"?: number,"transactional_reserve"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"email_quota_reservations": {
                  Row: {
                    "created_at": string,"email_class": string,"id": string,"org_id": string | null,"outbox_id": string,"quota_day_utc": string,"quota_month_utc": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email_class": string,"id"?: string,"org_id"?: string | null,"outbox_id": string,"quota_day_utc": string,"quota_month_utc": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"email_class"?: string,"id"?: string,"org_id"?: string | null,"outbox_id"?: string,"quota_day_utc"?: string,"quota_month_utc"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "email_quota_reservations_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_quota_reservations_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"email_suppressions": {
                  Row: {
                    "email": string,"reason": string,"suppressed_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "email": string,"reason": string,"suppressed_at"?: string
                  }
                  Update: {
                    "email"?: string,"reason"?: string,"suppressed_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"event_hosts": {
                  Row: {
                    "created_at": string,"created_by_user_id": string | null,"event_id": string,"expires_at": string,"id": string,"key_version": number,"last_used_at": string | null,"org_id": string,"person_id": string,"revoked_at": string | null,"token_hash": string,"walkin_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by_user_id"?: string | null,"event_id": string,"expires_at": string,"id"?: string,"key_version"?: number,"last_used_at"?: string | null,"org_id": string,"person_id": string,"revoked_at"?: string | null,"token_hash": string,"walkin_count"?: number
                  }
                  Update: {
                    "created_at"?: string,"created_by_user_id"?: string | null,"event_id"?: string,"expires_at"?: string,"id"?: string,"key_version"?: number,"last_used_at"?: string | null,"org_id"?: string,"person_id"?: string,"revoked_at"?: string | null,"token_hash"?: string,"walkin_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "event_hosts_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "event_hosts_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "event_hosts_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "event_hosts_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "event_hosts_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"event_manage_tokens": {
                  Row: {
                    "created_at": string,"event_id": string,"id": string,"key_version": number,"org_id": string,"person_id": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"event_id": string,"id": string,"key_version"?: number,"org_id": string,"person_id": string,"token_hash": string
                  }
                  Update: {
                    "created_at"?: string,"event_id"?: string,"id"?: string,"key_version"?: number,"org_id"?: string,"person_id"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "event_manage_tokens_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "event_manage_tokens_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "event_manage_tokens_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"event_private_details": {
                  Row: {
                    "event_id": string,"join_url": string | null,"org_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "event_id": string,"join_url"?: string | null,"org_id": string,"updated_at"?: string
                  }
                  Update: {
                    "event_id"?: string,"join_url"?: string | null,"org_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "event_private_details_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "event_private_details_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"event_series": {
                  Row: {
                    "client_request_id": string | null,"created_at": string,"created_by_user_id": string | null,"duration_minutes": number,"id": string,"local_start_time": string,"monthly_rule": string,"occurrence_count": number,"org_id": string,"recurrence_rule": string,"shift_template": NonNullable<Json>,"status": string,"timezone": string,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_request_id"?: string | null,"created_at"?: string,"created_by_user_id"?: string | null,"duration_minutes": number,"id"?: string,"local_start_time": string,"monthly_rule"?: string,"occurrence_count": number,"org_id": string,"recurrence_rule": string,"shift_template"?: NonNullable<Json>,"status"?: string,"timezone": string,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "client_request_id"?: string | null,"created_at"?: string,"created_by_user_id"?: string | null,"duration_minutes"?: number,"id"?: string,"local_start_time"?: string,"monthly_rule"?: string,"occurrence_count"?: number,"org_id"?: string,"recurrence_rule"?: string,"shift_template"?: NonNullable<Json>,"status"?: string,"timezone"?: string,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "event_series_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "event_series_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"events": {
                  Row: {
                    "accessibility_flags": (string)[],"accessibility_note": string | null,"address_public": boolean,"address_text": string | null,"created_at": string,"created_by": string | null,"description": string,"event_tags": (string)[],"event_type": string,"geo_lat": number | null,"geo_lng": number | null,"hero_image_url": string | null,"hero_storage_key": string | null,"host_name": string | null,"id": string,"is_sample": boolean,"location_type": string,"occurrence_index": number | null,"org_id": string,"series_detached_at": string | null,"series_id": string | null,"status": string,"title": string,"updated_at": string,"visibility": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accessibility_flags"?: (string)[],"accessibility_note"?: string | null,"address_public"?: boolean,"address_text"?: string | null,"created_at"?: string,"created_by"?: string | null,"description"?: string,"event_tags"?: (string)[],"event_type": string,"geo_lat"?: number | null,"geo_lng"?: number | null,"hero_image_url"?: string | null,"hero_storage_key"?: string | null,"host_name"?: string | null,"id"?: string,"is_sample"?: boolean,"location_type": string,"occurrence_index"?: number | null,"org_id": string,"series_detached_at"?: string | null,"series_id"?: string | null,"status": string,"title": string,"updated_at"?: string,"visibility"?: string
                  }
                  Update: {
                    "accessibility_flags"?: (string)[],"accessibility_note"?: string | null,"address_public"?: boolean,"address_text"?: string | null,"created_at"?: string,"created_by"?: string | null,"description"?: string,"event_tags"?: (string)[],"event_type"?: string,"geo_lat"?: number | null,"geo_lng"?: number | null,"hero_image_url"?: string | null,"hero_storage_key"?: string | null,"host_name"?: string | null,"id"?: string,"is_sample"?: boolean,"location_type"?: string,"occurrence_index"?: number | null,"org_id"?: string,"series_detached_at"?: string | null,"series_id"?: string | null,"status"?: string,"title"?: string,"updated_at"?: string,"visibility"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "events_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "events_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "events_series_fk"
      columns: ["series_id","org_id"]
isOneToOne: false
      referencedRelation: "event_series"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"field_log": {
                  Row: {
                    "activity_date": string,"activity_type": string,"attempts": number,"contacts": number,"created_at": string,"event_id": string | null,"id": string,"idempotency_key": string,"logged_by": string | null,"notes": string,"org_id": string,"shift_id": string | null,"support_ids": number,"updated_at": string,"volunteers_attended": number
                  }
                  ComputedFields: never
                  Insert: {
                    "activity_date": string,"activity_type": string,"attempts"?: number,"contacts"?: number,"created_at"?: string,"event_id"?: string | null,"id"?: string,"idempotency_key": string,"logged_by"?: string | null,"notes"?: string,"org_id": string,"shift_id"?: string | null,"support_ids"?: number,"updated_at"?: string,"volunteers_attended"?: number
                  }
                  Update: {
                    "activity_date"?: string,"activity_type"?: string,"attempts"?: number,"contacts"?: number,"created_at"?: string,"event_id"?: string | null,"id"?: string,"idempotency_key"?: string,"logged_by"?: string | null,"notes"?: string,"org_id"?: string,"shift_id"?: string | null,"support_ids"?: number,"updated_at"?: string,"volunteers_attended"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "field_log_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "field_log_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "field_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "field_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "field_log_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_shifts"
      referencedColumns: ["id","event_id","org_id"]
    },{
      foreignKeyName: "field_log_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["id","event_id","org_id"]
    }
                  ]
                },"followup_sends": {
                  Row: {
                    "attempt_count": number,"channel": string,"claim_expires_at": string,"claimed_at": string,"event_id": string,"id": string,"kind": string,"last_error": string | null,"org_id": string,"payload_frozen_at": string | null,"person_id": string,"provider_message_id": string | null,"rendered_payload": Json | null,"rsvp_id": string,"sent_at": string | null,"shift_local_date": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"channel"?: string,"claim_expires_at": string,"claimed_at"?: string,"event_id": string,"id"?: string,"kind": string,"last_error"?: string | null,"org_id": string,"payload_frozen_at"?: string | null,"person_id": string,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"rsvp_id": string,"sent_at"?: string | null,"shift_local_date": string,"status"?: string
                  }
                  Update: {
                    "attempt_count"?: number,"channel"?: string,"claim_expires_at"?: string,"claimed_at"?: string,"event_id"?: string,"id"?: string,"kind"?: string,"last_error"?: string | null,"org_id"?: string,"payload_frozen_at"?: string | null,"person_id"?: string,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"rsvp_id"?: string,"sent_at"?: string | null,"shift_local_date"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "followup_sends_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "followup_sends_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "followup_sends_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "followup_sends_rsvp_id_org_id_fkey"
      columns: ["rsvp_id","org_id"]
isOneToOne: false
      referencedRelation: "rsvps"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"memberships": {
                  Row: {
                    "can_call_time": boolean,"created_at": string,"id": string,"org_id": string,"role": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "can_call_time"?: boolean,"created_at"?: string,"id"?: string,"org_id": string,"role": string,"user_id": string
                  }
                  Update: {
                    "can_call_time"?: boolean,"created_at"?: string,"id"?: string,"org_id"?: string,"role"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "memberships_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "memberships_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"notification_log": {
                  Row: {
                    "channel": string,"id": string,"kind": string,"org_id": string,"provider_message_id": string | null,"rsvp_id": string | null,"sent_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "channel": string,"id"?: string,"kind": string,"org_id": string,"provider_message_id"?: string | null,"rsvp_id"?: string | null,"sent_at"?: string
                  }
                  Update: {
                    "channel"?: string,"id"?: string,"kind"?: string,"org_id"?: string,"provider_message_id"?: string | null,"rsvp_id"?: string | null,"sent_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notification_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notification_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notification_log_rsvp_id_org_id_fkey"
      columns: ["rsvp_id","org_id"]
isOneToOne: false
      referencedRelation: "rsvps"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"operator_view_sessions": {
                  Row: {
                    "ended_at": string | null,"expires_at": string,"id": string,"operator_user_id": string,"reason": string,"started_at": string,"target_org_id": string,"target_user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "ended_at"?: string | null,"expires_at": string,"id"?: string,"operator_user_id": string,"reason": string,"started_at"?: string,"target_org_id": string,"target_user_id"?: string | null
                  }
                  Update: {
                    "ended_at"?: string | null,"expires_at"?: string,"id"?: string,"operator_user_id"?: string,"reason"?: string,"started_at"?: string,"target_org_id"?: string,"target_user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "operator_view_sessions_target_org_id_fkey"
      columns: ["target_org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "operator_view_sessions_target_org_id_fkey"
      columns: ["target_org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"org_email_templates": {
                  Row: {
                    "body_template": string,"created_at": string,"id": string,"org_id": string,"subject_template": string,"template_key": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "body_template": string,"created_at"?: string,"id"?: string,"org_id": string,"subject_template": string,"template_key": string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "body_template"?: string,"created_at"?: string,"id"?: string,"org_id"?: string,"subject_template"?: string,"template_key"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "org_email_templates_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "org_email_templates_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"org_private_settings": {
                  Row: {
                    "contact_email": string,"digest_unsubscribe_key_version": number,"mailing_address": string | null,"org_id": string,"paid_for_by": string | null,"post_shift_followups_enabled": boolean,"updated_at": string,"weekly_digest_enabled": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "contact_email": string,"digest_unsubscribe_key_version"?: number,"mailing_address"?: string | null,"org_id": string,"paid_for_by"?: string | null,"post_shift_followups_enabled"?: boolean,"updated_at"?: string,"weekly_digest_enabled"?: boolean
                  }
                  Update: {
                    "contact_email"?: string,"digest_unsubscribe_key_version"?: number,"mailing_address"?: string | null,"org_id"?: string,"paid_for_by"?: string | null,"post_shift_followups_enabled"?: boolean,"updated_at"?: string,"weekly_digest_enabled"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "org_private_settings_org_id_fkey"
      columns: ["org_id"]
isOneToOne: true
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "org_private_settings_org_id_fkey"
      columns: ["org_id"]
isOneToOne: true
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"orgs": {
                  Row: {
                    "brand_color": string,"broadcast_approved_at": string | null,"created_at": string,"daily_broadcast_cap": number,"deleted_at": string | null,"external_donate_url": string | null,"has_sample_data": boolean,"id": string,"is_demo": boolean,"logo_storage_key": string | null,"logo_url": string | null,"monthly_broadcast_cap": number,"name": string,"org_type": string | null,"paused_at": string | null,"purge_after": string | null,"slug": string,"slug_canonical": string | null,"status": string,"suspended_at": string | null,"team_size": string | null,"timezone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "brand_color"?: string,"broadcast_approved_at"?: string | null,"created_at"?: string,"daily_broadcast_cap"?: number,"deleted_at"?: string | null,"external_donate_url"?: string | null,"has_sample_data"?: boolean,"id"?: string,"is_demo"?: boolean,"logo_storage_key"?: string | null,"logo_url"?: string | null,"monthly_broadcast_cap"?: number,"name": string,"org_type"?: string | null,"paused_at"?: string | null,"purge_after"?: string | null,"slug": string,"slug_canonical"?: never,"status"?: string,"suspended_at"?: string | null,"team_size"?: string | null,"timezone": string
                  }
                  Update: {
                    "brand_color"?: string,"broadcast_approved_at"?: string | null,"created_at"?: string,"daily_broadcast_cap"?: number,"deleted_at"?: string | null,"external_donate_url"?: string | null,"has_sample_data"?: boolean,"id"?: string,"is_demo"?: boolean,"logo_storage_key"?: string | null,"logo_url"?: string | null,"monthly_broadcast_cap"?: number,"name"?: string,"org_type"?: string | null,"paused_at"?: string | null,"purge_after"?: string | null,"slug"?: string,"slug_canonical"?: never,"status"?: string,"suspended_at"?: string | null,"team_size"?: string | null,"timezone"?: string
                  }
                  Relationships: [
                    
                  ]
                },"pending_org_signups": {
                  Row: {
                    "client_request_id": string,"created_at": string,"email_hash": string,"expires_at": string,"id": string,"org_name": string,"org_type": string | null,"payload_hash": string,"provisioned_org_id": string | null,"seed_sample_data": boolean,"slug": string,"team_size": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_request_id": string,"created_at"?: string,"email_hash": string,"expires_at": string,"id"?: string,"org_name": string,"org_type"?: string | null,"payload_hash": string,"provisioned_org_id"?: string | null,"seed_sample_data"?: boolean,"slug": string,"team_size"?: string | null
                  }
                  Update: {
                    "client_request_id"?: string,"created_at"?: string,"email_hash"?: string,"expires_at"?: string,"id"?: string,"org_name"?: string,"org_type"?: string | null,"payload_hash"?: string,"provisioned_org_id"?: string | null,"seed_sample_data"?: boolean,"slug"?: string,"team_size"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pending_org_signups_provisioned_org_id_fkey"
      columns: ["provisioned_org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pending_org_signups_provisioned_org_id_fkey"
      columns: ["provisioned_org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"people": {
                  Row: {
                    "availability": (string)[],"bad_email": boolean,"bad_phone": boolean,"broadcast_opt_out": boolean,"broadcast_opt_out_at": string | null,"created_at": string,"do_not_call": boolean,"do_not_call_at": string | null,"do_not_contact": boolean,"do_not_contact_at": string | null,"email": string,"first_name": string,"id": string,"interests": (string)[],"is_sample": boolean,"last_name": string,"next_action_at": string | null,"next_follow_up_at": string | null,"next_follow_up_note": string | null,"notes": string,"org_id": string,"owner_person_id": string | null,"phone": string | null,"pipeline_stage": string,"preferred_contact_method": string | null,"preferred_language": string | null,"referral_code": string | null,"referrer_person_id": string | null,"reminders_opt_out": boolean,"skills": (string)[],"sms_consent": boolean,"source_code": string | null,"unsubscribe_key_version": number,"unsubscribe_token_hash": string,"updated_at": string,"utm_campaign": string | null,"utm_medium": string | null,"utm_source": string | null,"ward_precinct": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "availability"?: (string)[],"bad_email"?: boolean,"bad_phone"?: boolean,"broadcast_opt_out"?: boolean,"broadcast_opt_out_at"?: string | null,"created_at"?: string,"do_not_call"?: boolean,"do_not_call_at"?: string | null,"do_not_contact"?: boolean,"do_not_contact_at"?: string | null,"email": string,"first_name": string,"id": string,"interests"?: (string)[],"is_sample"?: boolean,"last_name": string,"next_action_at"?: string | null,"next_follow_up_at"?: string | null,"next_follow_up_note"?: string | null,"notes"?: string,"org_id": string,"owner_person_id"?: string | null,"phone"?: string | null,"pipeline_stage"?: string,"preferred_contact_method"?: string | null,"preferred_language"?: string | null,"referral_code"?: string | null,"referrer_person_id"?: string | null,"reminders_opt_out"?: boolean,"skills"?: (string)[],"sms_consent"?: boolean,"source_code"?: string | null,"unsubscribe_key_version"?: number,"unsubscribe_token_hash": string,"updated_at"?: string,"utm_campaign"?: string | null,"utm_medium"?: string | null,"utm_source"?: string | null,"ward_precinct"?: string | null
                  }
                  Update: {
                    "availability"?: (string)[],"bad_email"?: boolean,"bad_phone"?: boolean,"broadcast_opt_out"?: boolean,"broadcast_opt_out_at"?: string | null,"created_at"?: string,"do_not_call"?: boolean,"do_not_call_at"?: string | null,"do_not_contact"?: boolean,"do_not_contact_at"?: string | null,"email"?: string,"first_name"?: string,"id"?: string,"interests"?: (string)[],"is_sample"?: boolean,"last_name"?: string,"next_action_at"?: string | null,"next_follow_up_at"?: string | null,"next_follow_up_note"?: string | null,"notes"?: string,"org_id"?: string,"owner_person_id"?: string | null,"phone"?: string | null,"pipeline_stage"?: string,"preferred_contact_method"?: string | null,"preferred_language"?: string | null,"referral_code"?: string | null,"referrer_person_id"?: string | null,"reminders_opt_out"?: boolean,"skills"?: (string)[],"sms_consent"?: boolean,"source_code"?: string | null,"unsubscribe_key_version"?: number,"unsubscribe_token_hash"?: string,"updated_at"?: string,"utm_campaign"?: string | null,"utm_medium"?: string | null,"utm_source"?: string | null,"ward_precinct"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "people_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "people_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "people_owner_org_fkey"
      columns: ["owner_person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "people_referrer_org_fkey"
      columns: ["referrer_person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"people_imports": {
                  Row: {
                    "applied_tag_ids": (string)[],"conflict_mode": string,"created_at": string,"created_by_user_id": string | null,"created_count": number,"default_source_code": string | null,"error_count": number,"filename": string,"id": string,"idempotency_key": string,"merged_count": number,"org_id": string,"row_errors": NonNullable<Json>,"skipped_count": number,"total_rows": number
                  }
                  ComputedFields: never
                  Insert: {
                    "applied_tag_ids"?: (string)[],"conflict_mode": string,"created_at"?: string,"created_by_user_id"?: string | null,"created_count"?: number,"default_source_code"?: string | null,"error_count"?: number,"filename": string,"id"?: string,"idempotency_key": string,"merged_count"?: number,"org_id": string,"row_errors"?: NonNullable<Json>,"skipped_count"?: number,"total_rows": number
                  }
                  Update: {
                    "applied_tag_ids"?: (string)[],"conflict_mode"?: string,"created_at"?: string,"created_by_user_id"?: string | null,"created_count"?: number,"default_source_code"?: string | null,"error_count"?: number,"filename"?: string,"id"?: string,"idempotency_key"?: string,"merged_count"?: number,"org_id"?: string,"row_errors"?: NonNullable<Json>,"skipped_count"?: number,"total_rows"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "people_imports_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "people_imports_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"person_accounts": {
                  Row: {
                    "created_at": string,"id": string,"org_id": string,"person_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"org_id": string,"person_id": string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"org_id"?: string,"person_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_accounts_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_accounts_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_accounts_person_org_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"person_external_ids": {
                  Row: {
                    "created_at": string,"created_by": string | null,"external_id": string,"id": string,"org_id": string,"person_id": string,"system": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"external_id": string,"id"?: string,"org_id": string,"person_id": string,"system": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"external_id"?: string,"id"?: string,"org_id"?: string,"person_id"?: string,"system"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_external_ids_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_external_ids_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_external_ids_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"person_referral_aliases": {
                  Row: {
                    "created_at": string,"org_id": string,"person_id": string,"referral_code": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"org_id": string,"person_id": string,"referral_code": string
                  }
                  Update: {
                    "created_at"?: string,"org_id"?: string,"person_id"?: string,"referral_code"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_referral_aliases_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_referral_aliases_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_referral_aliases_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"person_tags": {
                  Row: {
                    "created_at": string,"created_by": string | null,"org_id": string,"person_id": string,"tag_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"org_id": string,"person_id": string,"tag_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"org_id"?: string,"person_id"?: string,"tag_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_tags_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_tags_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_tags_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "person_tags_tag_id_org_id_fkey"
      columns: ["tag_id","org_id"]
isOneToOne: false
      referencedRelation: "supporter_tags"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"person_unsubscribe_aliases": {
                  Row: {
                    "created_at": string,"key_version": number,"org_id": string,"person_id": string,"unsubscribe_token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"key_version"?: number,"org_id": string,"person_id": string,"unsubscribe_token_hash": string
                  }
                  Update: {
                    "created_at"?: string,"key_version"?: number,"org_id"?: string,"person_id"?: string,"unsubscribe_token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_unsubscribe_aliases_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_unsubscribe_aliases_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_unsubscribe_aliases_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"platform_admins": {
                  Row: {
                    "created_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"rate_limits": {
                  Row: {
                    "count": number,"key": string,"window_expires_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "count": number,"key": string,"window_expires_at": string
                  }
                  Update: {
                    "count"?: number,"key"?: string,"window_expires_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"reminder_sends": {
                  Row: {
                    "attempt_count": number,"batch_key": string | null,"batch_position": number | null,"channel": string,"claim_expires_at": string,"claimed_at": string,"id": string,"kind": string,"last_error": string | null,"org_id": string,"payload_frozen_at": string | null,"provider_message_id": string | null,"rendered_payload": Json | null,"rsvp_id": string,"sent_at": string | null,"shift_starts_at": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"batch_key"?: string | null,"batch_position"?: number | null,"channel": string,"claim_expires_at": string,"claimed_at"?: string,"id"?: string,"kind": string,"last_error"?: string | null,"org_id": string,"payload_frozen_at"?: string | null,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"rsvp_id": string,"sent_at"?: string | null,"shift_starts_at": string,"status"?: string
                  }
                  Update: {
                    "attempt_count"?: number,"batch_key"?: string | null,"batch_position"?: number | null,"channel"?: string,"claim_expires_at"?: string,"claimed_at"?: string,"id"?: string,"kind"?: string,"last_error"?: string | null,"org_id"?: string,"payload_frozen_at"?: string | null,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"rsvp_id"?: string,"sent_at"?: string | null,"shift_starts_at"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reminder_sends_rsvp_id_org_id_fkey"
      columns: ["rsvp_id","org_id"]
isOneToOne: false
      referencedRelation: "rsvps"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"rsvps": {
                  Row: {
                    "created_at": string,"event_id": string,"id": string,"org_id": string,"person_id": string,"referrer_person_id": string | null,"shift_id": string,"source_code": string | null,"status": string,"updated_at": string,"utm_campaign": string | null,"utm_medium": string | null,"utm_source": string | null,"walkin_host_id": string | null,"walkin_idempotency_key": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"event_id": string,"id"?: string,"org_id": string,"person_id": string,"referrer_person_id"?: string | null,"shift_id": string,"source_code"?: string | null,"status": string,"updated_at"?: string,"utm_campaign"?: string | null,"utm_medium"?: string | null,"utm_source"?: string | null,"walkin_host_id"?: string | null,"walkin_idempotency_key"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"event_id"?: string,"id"?: string,"org_id"?: string,"person_id"?: string,"referrer_person_id"?: string | null,"shift_id"?: string,"source_code"?: string | null,"status"?: string,"updated_at"?: string,"utm_campaign"?: string | null,"utm_medium"?: string | null,"utm_source"?: string | null,"walkin_host_id"?: string | null,"walkin_idempotency_key"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "rsvps_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "rsvps_referrer_org_fkey"
      columns: ["referrer_person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "rsvps_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_shifts"
      referencedColumns: ["id","event_id","org_id"]
    },{
      foreignKeyName: "rsvps_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["id","event_id","org_id"]
    },{
      foreignKeyName: "rsvps_walkin_host_org_fkey"
      columns: ["walkin_host_id","org_id"]
isOneToOne: false
      referencedRelation: "event_hosts"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"saved_segments": {
                  Row: {
                    "created_at": string,"created_by": string | null,"description": string,"filter_spec": NonNullable<Json>,"id": string,"name": string,"org_id": string,"requires_financial_access": boolean,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"description"?: string,"filter_spec": NonNullable<Json>,"id"?: string,"name": string,"org_id": string,"requires_financial_access"?: boolean,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"description"?: string,"filter_spec"?: NonNullable<Json>,"id"?: string,"name"?: string,"org_id"?: string,"requires_financial_access"?: boolean,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "saved_segments_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "saved_segments_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"shift_debriefs": {
                  Row: {
                    "author_user_id": string | null,"created_at": string,"debrief_date": string,"event_id": string | null,"field_log_id": string | null,"general_notes": string,"id": string,"issue_notes": string,"issue_tags": (string)[],"org_id": string,"shift_id": string | null,"standout_volunteers": string,"turf_blockers": string,"turnout_vibe": string,"updated_at": string,"ward_precinct": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "author_user_id"?: string | null,"created_at"?: string,"debrief_date": string,"event_id"?: string | null,"field_log_id"?: string | null,"general_notes"?: string,"id"?: string,"issue_notes"?: string,"issue_tags"?: (string)[],"org_id": string,"shift_id"?: string | null,"standout_volunteers"?: string,"turf_blockers"?: string,"turnout_vibe": string,"updated_at"?: string,"ward_precinct"?: string | null
                  }
                  Update: {
                    "author_user_id"?: string | null,"created_at"?: string,"debrief_date"?: string,"event_id"?: string | null,"field_log_id"?: string | null,"general_notes"?: string,"id"?: string,"issue_notes"?: string,"issue_tags"?: (string)[],"org_id"?: string,"shift_id"?: string | null,"standout_volunteers"?: string,"turf_blockers"?: string,"turnout_vibe"?: string,"updated_at"?: string,"ward_precinct"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "shift_debriefs_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shift_debriefs_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shift_debriefs_field_log_id_org_id_fkey"
      columns: ["field_log_id","org_id"]
isOneToOne: false
      referencedRelation: "field_log"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shift_debriefs_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_debriefs_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_debriefs_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_shifts"
      referencedColumns: ["id","event_id","org_id"]
    },{
      foreignKeyName: "shift_debriefs_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["id","event_id","org_id"]
    }
                  ]
                },"shift_waitlist_entries": {
                  Row: {
                    "created_at": string,"event_id": string,"id": string,"org_id": string,"person_id": string,"promoted_at": string | null,"promoted_rsvp_id": string | null,"referrer_person_id": string | null,"shift_id": string,"source_code": string | null,"status": string,"updated_at": string,"utm_campaign": string | null,"utm_medium": string | null,"utm_source": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"event_id": string,"id"?: string,"org_id": string,"person_id": string,"promoted_at"?: string | null,"promoted_rsvp_id"?: string | null,"referrer_person_id"?: string | null,"shift_id": string,"source_code"?: string | null,"status"?: string,"updated_at"?: string,"utm_campaign"?: string | null,"utm_medium"?: string | null,"utm_source"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"event_id"?: string,"id"?: string,"org_id"?: string,"person_id"?: string,"promoted_at"?: string | null,"promoted_rsvp_id"?: string | null,"referrer_person_id"?: string | null,"shift_id"?: string,"source_code"?: string | null,"status"?: string,"updated_at"?: string,"utm_campaign"?: string | null,"utm_medium"?: string | null,"utm_source"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "shift_waitlist_entries_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_waitlist_entries_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_waitlist_entries_person_id_org_id_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shift_waitlist_entries_promoted_rsvp_id_org_id_fkey"
      columns: ["promoted_rsvp_id","org_id"]
isOneToOne: false
      referencedRelation: "rsvps"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shift_waitlist_entries_referrer_person_id_org_id_fkey"
      columns: ["referrer_person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shift_waitlist_entries_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_shifts"
      referencedColumns: ["id","event_id","org_id"]
    },{
      foreignKeyName: "shift_waitlist_entries_shift_id_event_id_org_id_fkey"
      columns: ["shift_id","event_id","org_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["id","event_id","org_id"]
    }
                  ]
                },"shifts": {
                  Row: {
                    "capacity": number | null,"created_at": string,"ends_at": string,"event_id": string,"id": string,"org_id": string,"sequence": number,"starts_at": string,"status": string,"waitlist_enabled": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "capacity"?: number | null,"created_at"?: string,"ends_at": string,"event_id": string,"id"?: string,"org_id": string,"sequence"?: number,"starts_at": string,"status"?: string,"waitlist_enabled"?: boolean
                  }
                  Update: {
                    "capacity"?: number | null,"created_at"?: string,"ends_at"?: string,"event_id"?: string,"id"?: string,"org_id"?: string,"sequence"?: number,"starts_at"?: string,"status"?: string,"waitlist_enabled"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "shifts_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shifts_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"storage_cleanup_queue": {
                  Row: {
                    "attempts": number,"bucket": string,"created_at": string,"id": string,"storage_key": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"bucket": string,"created_at"?: string,"id"?: string,"storage_key": string
                  }
                  Update: {
                    "attempts"?: number,"bucket"?: string,"created_at"?: string,"id"?: string,"storage_key"?: string
                  }
                  Relationships: [
                    
                  ]
                },"support_messages": {
                  Row: {
                    "body": string,"created_at": string,"id": string,"org_id": string | null,"page_path": string | null,"sender_email": string,"subject": string,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"created_at"?: string,"id"?: string,"org_id"?: string | null,"page_path"?: string | null,"sender_email": string,"subject": string,"user_id"?: string | null
                  }
                  Update: {
                    "body"?: string,"created_at"?: string,"id"?: string,"org_id"?: string | null,"page_path"?: string | null,"sender_email"?: string,"subject"?: string,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "support_messages_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "support_messages_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"supporter_activities": {
                  Row: {
                    "activity_type": string,"amount_cents": number | null,"created_at": string,"created_by": string | null,"created_by_person_id": string | null,"due_at": string | null,"fulfilled_on": string | null,"id": string,"notes": string,"occurred_on": string,"org_id": string,"person_id": string,"status": string,"title": string,"updated_at": string,"visibility": string
                  }
                  ComputedFields: never
                  Insert: {
                    "activity_type": string,"amount_cents"?: number | null,"created_at"?: string,"created_by"?: string | null,"created_by_person_id"?: string | null,"due_at"?: string | null,"fulfilled_on"?: string | null,"id"?: string,"notes"?: string,"occurred_on": string,"org_id": string,"person_id": string,"status"?: string,"title": string,"updated_at"?: string,"visibility"?: string
                  }
                  Update: {
                    "activity_type"?: string,"amount_cents"?: number | null,"created_at"?: string,"created_by"?: string | null,"created_by_person_id"?: string | null,"due_at"?: string | null,"fulfilled_on"?: string | null,"id"?: string,"notes"?: string,"occurred_on"?: string,"org_id"?: string,"person_id"?: string,"status"?: string,"title"?: string,"updated_at"?: string,"visibility"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supporter_activities_creator_person_org_fkey"
      columns: ["created_by_person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "supporter_activities_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supporter_activities_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supporter_activities_person_org_fkey"
      columns: ["person_id","org_id"]
isOneToOne: false
      referencedRelation: "people"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"supporter_tags": {
                  Row: {
                    "color": string,"created_at": string,"created_by": string | null,"id": string,"name": string,"org_id": string,"slug": string
                  }
                  ComputedFields: never
                  Insert: {
                    "color"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"org_id": string,"slug": string
                  }
                  Update: {
                    "color"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"org_id"?: string,"slug"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supporter_tags_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supporter_tags_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"weekly_digest_sends": {
                  Row: {
                    "attempt_count": number,"claim_expires_at": string,"claimed_at": string,"id": string,"iso_week": string,"last_error": string | null,"org_id": string,"payload_frozen_at": string | null,"provider_message_id": string | null,"rendered_payload": Json | null,"sent_at": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"claim_expires_at": string,"claimed_at"?: string,"id"?: string,"iso_week": string,"last_error"?: string | null,"org_id": string,"payload_frozen_at"?: string | null,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"sent_at"?: string | null,"status"?: string
                  }
                  Update: {
                    "attempt_count"?: number,"claim_expires_at"?: string,"claimed_at"?: string,"id"?: string,"iso_week"?: string,"last_error"?: string | null,"org_id"?: string,"payload_frozen_at"?: string | null,"provider_message_id"?: string | null,"rendered_payload"?: Json | null,"sent_at"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "weekly_digest_sends_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "weekly_digest_sends_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                },"win_plan_settings": {
                  Row: {
                    "baseline_support_pct": number,"campaign_start_date": string | null,"election_date": string,"expected_turnout_pct": number,"org_id": string,"registered_voters": number,"support_id_buffer": number,"target_contact_rate": number,"target_contacts_per_shift": number,"target_support_id_rate": number,"updated_at": string,"updated_by": string | null,"win_threshold_pct": number
                  }
                  ComputedFields: never
                  Insert: {
                    "baseline_support_pct"?: number,"campaign_start_date"?: string | null,"election_date": string,"expected_turnout_pct"?: number,"org_id": string,"registered_voters"?: number,"support_id_buffer"?: number,"target_contact_rate"?: number,"target_contacts_per_shift"?: number,"target_support_id_rate"?: number,"updated_at"?: string,"updated_by"?: string | null,"win_threshold_pct"?: number
                  }
                  Update: {
                    "baseline_support_pct"?: number,"campaign_start_date"?: string | null,"election_date"?: string,"expected_turnout_pct"?: number,"org_id"?: string,"registered_voters"?: number,"support_id_buffer"?: number,"target_contact_rate"?: number,"target_contacts_per_shift"?: number,"target_support_id_rate"?: number,"updated_at"?: string,"updated_by"?: string | null,"win_threshold_pct"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "win_plan_settings_org_id_fkey"
      columns: ["org_id"]
isOneToOne: true
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "win_plan_settings_org_id_fkey"
      columns: ["org_id"]
isOneToOne: true
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "public_events": {
                  Row: {
                    "accessibility_flags": (string)[],"accessibility_note": string | null,"address_public": boolean,"address_text": string | null,"created_at": string,"description": string,"event_tags": (string)[],"event_type": string,"geo_lat": number | null,"geo_lng": number | null,"hero_image_url": string | null,"host_name": string | null,"id": string,"location_type": string,"occurrence_index": number | null,"org_id": string,"series_id": string | null,"title": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "events_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "events_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "public_orgs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "events_series_fk"
      columns: ["series_id","org_id"]
isOneToOne: false
      referencedRelation: "event_series"
      referencedColumns: ["id","org_id"]
    }
                  ]
                },"public_orgs": {
                  Row: {
                    "brand_color": string,"external_donate_url": string | null,"id": string,"logo_url": string | null,"name": string,"slug": string,"timezone": string
                  }
                  ComputedFields: never
                  Insert: {
                           "brand_color"?: string | null,"external_donate_url"?: string | null,"id"?: string | null,"logo_url"?: string | null,"name"?: string | null,"slug"?: string | null,"timezone"?: string | null
                         }
                        Update: {
                           "brand_color"?: string | null,"external_donate_url"?: string | null,"id"?: string | null,"logo_url"?: string | null,"name"?: string | null,"slug"?: string | null,"timezone"?: string | null
                         }
                        Relationships: [
                    
                  ]
                },"public_shifts": {
                  Row: {
                    "capacity": number | null,"ends_at": string,"event_id": string,"has_waitlist": boolean | null,"id": string,"org_id": string,"starts_at": string,"status": string,"taken_spots": number | null,"waitlist_enabled": boolean
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "shifts_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "shifts_event_id_org_id_fkey"
      columns: ["event_id","org_id"]
isOneToOne: false
      referencedRelation: "public_events"
      referencedColumns: ["id","org_id"]
    }
                  ]
                }
          }
          Functions: {
            "assign_supporter_owner_and_next_action":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_next_action_at": string,"p_org_id": string,"p_owner_person_id": string,"p_person_id": string,"p_pipeline_stage"?: string }; Returns: {
              "availability": (string)[],
"bad_email": boolean,
"bad_phone": boolean,
"broadcast_opt_out": boolean,
"broadcast_opt_out_at": string | null,
"created_at": string,
"do_not_call": boolean,
"do_not_call_at": string | null,
"do_not_contact": boolean,
"do_not_contact_at": string | null,
"email": string,
"first_name": string,
"id": string,
"interests": (string)[],
"is_sample": boolean,
"last_name": string,
"next_action_at": string | null,
"next_follow_up_at": string | null,
"next_follow_up_note": string | null,
"notes": string,
"org_id": string,
"owner_person_id": string | null,
"phone": string | null,
"pipeline_stage": string,
"preferred_contact_method": string | null,
"preferred_language": string | null,
"referral_code": string | null,
"referrer_person_id": string | null,
"reminders_opt_out": boolean,
"skills": (string)[],
"sms_consent": boolean,
"source_code": string | null,
"unsubscribe_key_version": number,
"unsubscribe_token_hash": string,
"updated_at": string,
"utm_campaign": string | null,
"utm_medium": string | null,
"utm_source": string | null,
"ward_precinct": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "people"
        isOneToOne: true
        isSetofReturn: false
      } },
"bulk_update_supporters":
{ Args: { "p_action": string,"p_actor_aal": string,"p_actor_user_id": string,"p_next_follow_up_at"?: string,"p_next_follow_up_note"?: string,"p_org_id": string,"p_owner_person_id"?: string,"p_person_ids": (string)[],"p_tag_ids"?: (string)[] }; Returns: Json
                           },
"cancel_broadcast_email":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_broadcast_id": string,"p_org_id": string }; Returns: {
              "audience_type": string,
"body_markdown": string,
"bounced_count": number,
"cancelled_at": string | null,
"complained_count": number,
"completed_at": string | null,
"created_at": string,
"created_by_user_id": string | null,
"cta_label": string | null,
"cta_url": string | null,
"event_id": string | null,
"event_rsvp_scope": string | null,
"failed_count": number,
"id": string,
"org_id": string,
"preview_text": string | null,
"queued_at": string | null,
"queued_by_user_id": string | null,
"recipient_snapshot_count": number,
"requires_financial_access": boolean,
"segment_id": string | null,
"sent_count": number,
"status": string,
"subject": string,
"suppressed_count": number,
"title": string,
"unknown_count": number,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "broadcast_emails"
        isOneToOne: true
        isSetofReturn: false
      } },
"cancel_event":
{ Args: { "p_event_id": string,"p_org_id": string }; Returns: {
              "cancelled_rsvp_count": number,"cancelled_shift_count": number,"event_id": string,"queued_outbox_count": number
            }[]
                           },
"cancel_recurring_event_series":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_include_detached"?: boolean,"p_org_id": string,"p_series_id": string }; Returns: Json
                           },
"cancel_rsvp":
{ Args: { "p_manage_token_hash": string,"p_min_key_ver": number,"p_preallocated_manage_tokens"?: Json,"p_shift_id": string }; Returns: {
              "cancelled_rsvp_id": string,"outbox_id": string,"outcome": string
            }[]
                           },
"cancel_shift":
{ Args: { "p_org_id": string,"p_shift_id": string }; Returns: {
              "cancelled_rsvp_count": number,"queued_outbox_count": number,"sequence": number,"shift_id": string
            }[]
                           },
"cancel_supporter_rsvp_from_portal":
{ Args: { "p_actor_user_id": string,"p_org_id": string,"p_preallocated_manage_tokens"?: Json,"p_rsvp_id": string }; Returns: {
              "cancelled_rsvp_id": string,"outbox_id": string,"outcome": string
            }[]
                           },
"change_rsvp_shifts":
{ Args: { "p_manage_token_hash": string,"p_min_key_ver": number,"p_preallocated_manage_tokens"?: Json,"p_target_shift_ids": (string)[] }; Returns: {
              "active_shift_ids": (string)[],"outbox_id": string,"outcome": string
            }[]
                           },
"check_and_increment_rate_limit":
{ Args: { "p_key": string,"p_limit": number,"p_window_seconds": number }; Returns: boolean
                           },
"claim_broadcast_sends_batch":
{ Args: { "p_limit"?: number,"p_per_org_cap"?: number }; Returns: {
              "attempt_count": number,"broadcast_id": string,"claim_expires_at": string,"id": string,"org_id": string,"payload_frozen_at": string,"person_id": string,"recipient_email_hash": string,"rendered_payload": Json
            }[]
                           },
"claim_due_followups":
{ Args: { "p_batch_size"?: number }; Returns: {
              "attempt_count": number,"claim_expires_at": string,"event_id": string,"id": string,"kind": string,"org_id": string,"payload_frozen_at": string,"person_id": string,"rendered_payload": Json,"rsvp_id": string,"shift_local_date": string
            }[]
                           },
"claim_due_reminders":
{ Args: { "p_batch_size"?: number }; Returns: {
              "attempt_count": number,"channel": string,"claim_expires_at": string,"id": string,"kind": string,"org_id": string,"rsvp_id": string,"shift_starts_at": string
            }[]
                           },
"claim_due_weekly_digests":
{ Args: { "p_batch_size"?: number }; Returns: {
              "attempt_count": number,"claim_expires_at": string,"id": string,"iso_week": string,"org_id": string,"payload_frozen_at": string,"rendered_payload": Json
            }[]
                           },
"claim_next_call_queue_item":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_session_id": string }; Returns: Json
                           },
"claim_outbox_batch":
{ Args: { "p_batch_size"?: number }; Returns: {
              "attempt_count": number,"claim_expires_at": string,"created_at": string,"event_id": string,"id": string,"kind": string,"org_id": string,"payload": Json,"person_id": string
            }[]
                           },
"claim_outbox_row":
{ Args: { "p_outbox_id": string }; Returns: {
              "attempt_count": number,"claim_expires_at": string,"created_at": string,"event_id": string,"id": string,"kind": string,"org_id": string,"payload": Json,"person_id": string
            }[]
                           },
"clear_workspace_sample_data":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string }; Returns: Json
                           },
"complete_broadcast_email_if_done":
{ Args: { "p_broadcast_id": string }; Returns: Json
                           },
"create_broadcast_email":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_audience_type"?: string,"p_body_markdown"?: string,"p_cta_label"?: string,"p_cta_url"?: string,"p_event_id"?: string,"p_event_rsvp_scope"?: string,"p_org_id": string,"p_preview_text"?: string,"p_segment_id"?: string,"p_subject": string,"p_title": string }; Returns: {
              "audience_type": string,
"body_markdown": string,
"bounced_count": number,
"cancelled_at": string | null,
"complained_count": number,
"completed_at": string | null,
"created_at": string,
"created_by_user_id": string | null,
"cta_label": string | null,
"cta_url": string | null,
"event_id": string | null,
"event_rsvp_scope": string | null,
"failed_count": number,
"id": string,
"org_id": string,
"preview_text": string | null,
"queued_at": string | null,
"queued_by_user_id": string | null,
"recipient_snapshot_count": number,
"requires_financial_access": boolean,
"segment_id": string | null,
"sent_count": number,
"status": string,
"subject": string,
"suppressed_count": number,
"title": string,
"unknown_count": number,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "broadcast_emails"
        isOneToOne: true
        isSetofReturn: false
      } },
"create_call_script":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_body": string,"p_org_id": string,"p_script_type": string,"p_title": string }; Returns: Json
                           },
"create_call_session":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_client_request_id"?: string,"p_enqueue_on_create"?: boolean,"p_max_attempts"?: number,"p_max_queue_size"?: number,"p_org_id": string,"p_person_ids"?: (string)[],"p_script_id"?: string,"p_session_type": string,"p_source_segment_id"?: string,"p_target_event_id"?: string,"p_title": string }; Returns: Json
                           },
"create_event_host":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_event_id": string,"p_expires_at": string,"p_host_id": string,"p_key_version": number,"p_org_id": string,"p_person_id": string,"p_token_hash": string }; Returns: Json
                           },
"create_field_log_entry":
{ Args: { "p_activity_date": string,"p_activity_type": string,"p_actor_user_id": string,"p_attempts": number,"p_contacts": number,"p_event_id": string,"p_idempotency_key": string,"p_notes": string,"p_org_id": string,"p_shift_id": string,"p_support_ids": number,"p_volunteers_attended": number }; Returns: Json
                           },
"create_or_update_rsvp":
{ Args: { "p_event_id": string,"p_manage_hash": string,"p_manage_key_ver": number,"p_manage_token_id": string,"p_org_id": string,"p_person_id": string,"p_person_input": Json,"p_shift_ids": (string)[],"p_unsub_hash": string,"p_unsub_key_ver": number }; Returns: {
              "manage_token_id": string,"outbox_id": string,"outcome": string,"person_id": string
            }[]
                           },
"create_recurring_event_series":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_anchor_local_date": string,"p_client_request_id": string,"p_duration_minutes": number,"p_event_input": Json,"p_local_start_time": string,"p_occurrence_count": number,"p_org_id": string,"p_recurrence_rule": string,"p_shift_template"?: Json,"p_timezone": string }; Returns: Json
                           },
"create_saved_segment":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_description": string,"p_filter_spec": Json,"p_name": string,"p_org_id": string }; Returns: {
              "created_at": string,
"created_by": string | null,
"description": string,
"filter_spec": NonNullable<Json>,
"id": string,
"name": string,
"org_id": string,
"requires_financial_access": boolean,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "saved_segments"
        isOneToOne: true
        isSetofReturn: false
      } },
"create_shift_debrief":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_debrief_date": string,"p_event_id"?: string,"p_field_log_id"?: string,"p_general_notes"?: string,"p_issue_notes"?: string,"p_issue_tags"?: (string)[],"p_org_id": string,"p_shift_id"?: string,"p_standout_volunteers"?: string,"p_turf_blockers"?: string,"p_turnout_vibe": string,"p_ward_precinct"?: string }; Returns: {
              "author_user_id": string | null,
"created_at": string,
"debrief_date": string,
"event_id": string | null,
"field_log_id": string | null,
"general_notes": string,
"id": string,
"issue_notes": string,
"issue_tags": (string)[],
"org_id": string,
"shift_id": string | null,
"standout_volunteers": string,
"turf_blockers": string,
"turnout_vibe": string,
"updated_at": string,
"ward_precinct": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "shift_debriefs"
        isOneToOne: true
        isSetofReturn: false
      } },
"create_supporter_activity":
{ Args: { "p_activity_type": string,"p_actor_aal": string,"p_actor_user_id": string,"p_amount_cents": number,"p_fulfilled_on"?: string,"p_notes": string,"p_occurred_on": string,"p_org_id": string,"p_person_id": string,"p_status": string,"p_title": string,"p_visibility"?: string }; Returns: {
              "activity_type": string,
"amount_cents": number | null,
"created_at": string,
"created_by": string | null,
"created_by_person_id": string | null,
"due_at": string | null,
"fulfilled_on": string | null,
"id": string,
"notes": string,
"occurred_on": string,
"org_id": string,
"person_id": string,
"status": string,
"title": string,
"updated_at": string,
"visibility": string
            }
                          SetofOptions: {
        from: "*"
        to: "supporter_activities"
        isOneToOne: true
        isSetofReturn: false
      } },
"create_supporter_person":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_availability"?: (string)[],"p_bad_email"?: boolean,"p_bad_phone"?: boolean,"p_do_not_call"?: boolean,"p_do_not_contact"?: boolean,"p_email": string,"p_first_name": string,"p_interests"?: (string)[],"p_last_name": string,"p_next_action_at"?: string,"p_notes": string,"p_org_id": string,"p_owner_person_id"?: string,"p_person_id": string,"p_phone": string,"p_pipeline_stage"?: string,"p_preferred_contact_method"?: string,"p_preferred_language"?: string,"p_referrer_person_id"?: string,"p_skills"?: (string)[],"p_source_code"?: string,"p_unsub_hash": string,"p_unsub_key_ver": number,"p_utm_campaign"?: string,"p_utm_medium"?: string,"p_utm_source"?: string,"p_ward_precinct"?: string }; Returns: {
              "availability": (string)[],
"bad_email": boolean,
"bad_phone": boolean,
"broadcast_opt_out": boolean,
"broadcast_opt_out_at": string | null,
"created_at": string,
"do_not_call": boolean,
"do_not_call_at": string | null,
"do_not_contact": boolean,
"do_not_contact_at": string | null,
"email": string,
"first_name": string,
"id": string,
"interests": (string)[],
"is_sample": boolean,
"last_name": string,
"next_action_at": string | null,
"next_follow_up_at": string | null,
"next_follow_up_note": string | null,
"notes": string,
"org_id": string,
"owner_person_id": string | null,
"phone": string | null,
"pipeline_stage": string,
"preferred_contact_method": string | null,
"preferred_language": string | null,
"referral_code": string | null,
"referrer_person_id": string | null,
"reminders_opt_out": boolean,
"skills": (string)[],
"sms_consent": boolean,
"source_code": string | null,
"unsubscribe_key_version": number,
"unsubscribe_token_hash": string,
"updated_at": string,
"utm_campaign": string | null,
"utm_medium": string | null,
"utm_source": string | null,
"ward_precinct": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "people"
        isOneToOne: true
        isSetofReturn: false
      } },
"create_supporter_tag":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_color"?: string,"p_name": string,"p_org_id": string,"p_slug": string }; Returns: {
              "color": string,
"created_at": string,
"created_by": string | null,
"id": string,
"name": string,
"org_id": string,
"slug": string
            }
                          SetofOptions: {
        from: "*"
        to: "supporter_tags"
        isOneToOne: true
        isSetofReturn: false
      } },
"delete_broadcast_email":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_broadcast_id": string,"p_org_id": string }; Returns: Json
                           },
"delete_field_log_entry":
{ Args: { "p_actor_user_id": string,"p_id": string,"p_org_id": string }; Returns: Json
                           },
"delete_person_external_id":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_person_id": string,"p_system": string }; Returns: string
                           },
"delete_saved_segment":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_segment_id": string }; Returns: string
                           },
"delete_shift_debrief":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_debrief_id": string,"p_org_id": string }; Returns: undefined
                           },
"delete_supporter_activity":
{ Args: { "p_activity_id": string,"p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_person_id": string }; Returns: string
                           },
"delete_supporter_tag":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_tag_id": string }; Returns: string
                           },
"disable_org_weekly_digest_by_unsubscribe":
{ Args: { "p_org_id": string }; Returns: Json
                           },
"duplicate_event":
{ Args: { "p_actor_id": string,"p_event_id": string,"p_new_shifts": Json,"p_org_id": string }; Returns: string
                           },
"end_calling_session":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_session_id": string,"p_status"?: string }; Returns: Json
                           },
"ensure_person_referral_code":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_code": string,"p_org_id": string,"p_person_id": string }; Returns: string
                           },
"ensure_supporter_referral_code":
{ Args: { "p_actor_user_id": string,"p_candidate_code": string,"p_org_id": string }; Returns: string
                           },
"finalize_email_quota_reservation":
{ Args: { "p_outbox_id": string,"p_outcome": string }; Returns: Json
                           },
"find_auth_user_id_by_email":
{ Args: { "p_email": string }; Returns: string
                           },
"find_duplicate_people":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_limit"?: number,"p_org_id": string }; Returns: Json
                           },
"get_call_session_summary":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_session_id": string }; Returns: Json
                           },
"get_host_event_roster":
{ Args: { "p_token_hash": string }; Returns: Json
                           },
"get_org_supporter_summary":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_lapsed_days"?: number,"p_org_id": string }; Returns: {
              "attended_volunteers": number,"endorsements": number,"fulfilled_donors": number,"fulfilled_total_cents": number,"house_party_hosts": number,"lapsed_count": number,"lapsed_days": number,"pledged_donors": number,"pledged_total_cents": number,"portal_activated": number,"total_supporters": number,"volunteers": number,"yard_sign_hosts": number
            }[]
                           },
"get_weekly_digest_stats":
{ Args: { "p_org_id": string }; Returns: Json
                           },
"get_win_plan_aggregates":
{ Args: { "p_actor_user_id": string,"p_org_id": string }; Returns: Json
                           },
"heartbeat_call_queue_lease":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_queue_item_id": string }; Returns: {
              "attempt_count": number,
"created_at": string,
"id": string,
"last_disposition": string | null,
"lease_expires_at": string | null,
"leased_by": string | null,
"not_before": string | null,
"org_id": string,
"person_id": string,
"session_id": string,
"session_type": string,
"status": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "call_queue_items"
        isOneToOne: true
        isSetofReturn: false
      } },
"host_record_walkin":
{ Args: { "p_email": string,"p_first_name": string,"p_idempotency_key": string,"p_last_name": string,"p_person_id": string,"p_phone"?: string,"p_shift_id": string,"p_token_hash": string,"p_unsub_hash": string,"p_unsub_key_ver": number }; Returns: Json
                           },
"host_update_rsvp_attendance":
{ Args: { "p_rsvp_id": string,"p_status": string,"p_token_hash": string }; Returns: Json
                           },
"import_people_batch":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_applied_tag_ids"?: (string)[],"p_conflict_mode": string,"p_default_source_code"?: string,"p_filename": string,"p_idempotency_key": string,"p_org_id": string,"p_rows"?: Json }; Returns: {
              "applied_tag_ids": (string)[],
"conflict_mode": string,
"created_at": string,
"created_by_user_id": string | null,
"created_count": number,
"default_source_code": string | null,
"error_count": number,
"filename": string,
"id": string,
"idempotency_key": string,
"merged_count": number,
"org_id": string,
"row_errors": NonNullable<Json>,
"skipped_count": number,
"total_rows": number
            }
                          SetofOptions: {
        from: "*"
        to: "people_imports"
        isOneToOne: true
        isSetofReturn: false
      } },
"join_shift_waitlist":
{ Args: { "p_event_id": string,"p_org_id": string,"p_person_id": string,"p_person_input": Json,"p_shift_id": string,"p_unsub_hash": string,"p_unsub_key_ver": number }; Returns: {
              "outbox_id": string,"outcome": string,"waitlist_entry_id": string
            }[]
                           },
"link_verified_person_accounts":
{ Args: { "p_user_id": string,"p_verified_email": string }; Returns: {
              "org_id": string,"person_id": string,"status": string
            }[]
                           },
"list_org_admin_accessibility":
{ Args: { "p_org_id": string }; Returns: {
              "email": string,"is_banned": boolean,"is_deleted": boolean,"user_id": string,"verified_totp_count": number
            }[]
                           },
"list_org_members":
{ Args: { "p_org_id": string }; Returns: {
              "created_at": string,"email": string,"membership_id": string,"role": string,"user_id": string
            }[]
                           },
"list_org_supporters":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_filter_spec"?: Json,"p_include_dnc"?: boolean,"p_lapsed_days"?: number,"p_org_id": string,"p_page"?: number,"p_page_size"?: number,"p_search"?: string,"p_segment_id"?: string,"p_sort_by"?: string,"p_type"?: string }; Returns: {
              "activity_count": number,"activity_types": (string)[],"attended_count": number,"bad_email": boolean,"bad_phone": boolean,"created_at": string,"do_not_call": boolean,"do_not_contact": boolean,"email": string,"engagement_stage": string,"first_name": string,"has_portal_account": boolean,"is_contactable_email": boolean,"is_contactable_phone": boolean,"is_email_suppressed": boolean,"is_lapsed": boolean,"is_repeat_volunteer": boolean,"last_attended_on": string,"last_contacted_on": string,"last_engaged_on": string,"last_name": string,"next_action_at": string,"next_follow_up_at": string,"next_follow_up_note": string,"no_show_count": number,"owner_person_id": string,"person_id": string,"phone": string,"pipeline_stage": string,"preferred_contact_method": string,"preferred_language": string,"reminders_opt_out": boolean,"show_rate": number,"source_code": string,"tag_ids": (string)[],"total_count": number,"upcoming_rsvp_count": number,"updated_at": string,"ward_precinct": string
            }[]
                           },
"list_saved_segments_with_counts":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string }; Returns: {
              "created_at": string,"created_by": string,"description": string,"filter_spec": Json,"id": string,"match_count": number,"name": string,"org_id": string,"requires_financial_access": boolean,"updated_at": string
            }[]
                           },
"log_supporter_touch_with_followup":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_clear_follow_up"?: boolean,"p_next_follow_up_at"?: string,"p_next_follow_up_note"?: string,"p_notes"?: string,"p_occurred_on"?: string,"p_org_id": string,"p_person_id": string,"p_title": string }; Returns: Json
                           },
"merge_supporter_people":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_field_overrides"?: Json,"p_org_id": string,"p_preallocated_manage_tokens"?: Json,"p_primary_person_id": string,"p_secondary_person_id": string }; Returns: Json
                           },
"populate_call_session_queue":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_limit"?: number,"p_org_id": string,"p_person_ids"?: (string)[],"p_segment_id"?: string,"p_session_id": string }; Returns: Json
                           },
"provision_self_serve_workspace":
{ Args: { "p_client_request_id": string,"p_payload_hash": string,"p_pending_signup_id": string,"p_user_id": string }; Returns: Json
                           },
"prune_expired_email_payloads":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"prune_expired_rate_limits":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"queue_broadcast_email":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_broadcast_id": string,"p_expected_segment_hash"?: string,"p_expected_updated_at": string,"p_org_id": string }; Returns: {
              "audience_type": string,
"body_markdown": string,
"bounced_count": number,
"cancelled_at": string | null,
"complained_count": number,
"completed_at": string | null,
"created_at": string,
"created_by_user_id": string | null,
"cta_label": string | null,
"cta_url": string | null,
"event_id": string | null,
"event_rsvp_scope": string | null,
"failed_count": number,
"id": string,
"org_id": string,
"preview_text": string | null,
"queued_at": string | null,
"queued_by_user_id": string | null,
"recipient_snapshot_count": number,
"requires_financial_access": boolean,
"segment_id": string | null,
"sent_count": number,
"status": string,
"subject": string,
"suppressed_count": number,
"title": string,
"unknown_count": number,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "broadcast_emails"
        isOneToOne: true
        isSetofReturn: false
      } },
"record_broadcast_webhook_event":
{ Args: { "p_broadcast_send_id"?: string,"p_event_type": string,"p_provider_message_id"?: string }; Returns: Json
                           },
"record_call_result":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_callback_at"?: string,"p_disposition": string,"p_idempotency_key": string,"p_manage_hash"?: string,"p_manage_key_ver"?: number,"p_manage_token_id"?: string,"p_notes"?: string,"p_org_id": string,"p_pledge_amount_cents"?: number,"p_queue_item_id": string,"p_rsvp_shift_id"?: string }; Returns: Json
                           },
"record_walk_in":
{ Args: { "p_event_id": string,"p_org_id": string,"p_person_id": string,"p_person_input": Json,"p_shift_id": string,"p_unsub_hash": string,"p_unsub_key_ver": number }; Returns: {
              "person_id": string,"rsvp_id": string,"status": string,"was_existing_rsvp": boolean
            }[]
                           },
"release_call_queue_lease":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_queue_item_id": string }; Returns: {
              "attempt_count": number,
"created_at": string,
"id": string,
"last_disposition": string | null,
"lease_expires_at": string | null,
"leased_by": string | null,
"not_before": string | null,
"org_id": string,
"person_id": string,
"session_id": string,
"session_type": string,
"status": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "call_queue_items"
        isOneToOne: true
        isSetofReturn: false
      } },
"reschedule_supporter_rsvp_from_portal":
{ Args: { "p_actor_user_id": string,"p_manage_hash": string,"p_manage_key_ver": number,"p_manage_token_id": string,"p_org_id": string,"p_preallocated_manage_tokens"?: Json,"p_rsvp_id": string,"p_target_shift_id": string }; Returns: {
              "cancelled_rsvp_id": string,"new_rsvp_id": string,"outbox_id": string,"outcome": string
            }[]
                           },
"reserve_email_quota_for_outbox":
{ Args: { "p_email_class": string,"p_now_utc"?: string,"p_org_id": string,"p_outbox_id": string }; Returns: Json
                           },
"reset_org_email_template":
{ Args: { "p_actor_user_id": string,"p_org_id": string,"p_template_key": string }; Returns: Json
                           },
"revoke_event_host":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_host_id": string,"p_org_id": string }; Returns: Json
                           },
"rotate_person_referral_code":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_new_code"?: string,"p_org_id": string,"p_person_id": string }; Returns: string
                           },
"seed_starter_segments_for_org":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string }; Returns: Json
                           },
"set_person_tags":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_person_id": string,"p_tag_ids": (string)[] }; Returns: (string)[]
                           },
"transition_workspace_lifecycle":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_org_id": string,"p_target_state": string,"p_typed_slug"?: string }; Returns: Json
                           },
"update_broadcast_email":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_audience_type"?: string,"p_body_markdown"?: string,"p_broadcast_id": string,"p_cta_label"?: string,"p_cta_url"?: string,"p_event_id"?: string,"p_event_rsvp_scope"?: string,"p_org_id": string,"p_preview_text"?: string,"p_segment_id"?: string,"p_subject": string,"p_title": string }; Returns: {
              "audience_type": string,
"body_markdown": string,
"bounced_count": number,
"cancelled_at": string | null,
"complained_count": number,
"completed_at": string | null,
"created_at": string,
"created_by_user_id": string | null,
"cta_label": string | null,
"cta_url": string | null,
"event_id": string | null,
"event_rsvp_scope": string | null,
"failed_count": number,
"id": string,
"org_id": string,
"preview_text": string | null,
"queued_at": string | null,
"queued_by_user_id": string | null,
"recipient_snapshot_count": number,
"requires_financial_access": boolean,
"segment_id": string | null,
"sent_count": number,
"status": string,
"subject": string,
"suppressed_count": number,
"title": string,
"unknown_count": number,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "broadcast_emails"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_call_script":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_body"?: string,"p_org_id": string,"p_script_id": string,"p_status"?: string,"p_title"?: string }; Returns: Json
                           },
"update_call_session":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_max_attempts"?: number,"p_org_id": string,"p_script_id"?: string,"p_session_id": string,"p_status"?: string,"p_title"?: string }; Returns: {
              "client_request_id": string | null,
"closed_at": string | null,
"created_at": string,
"created_by": string | null,
"id": string,
"max_attempts": number,
"org_id": string,
"script_id": string | null,
"session_type": string,
"source_segment_id": string | null,
"status": string,
"target_event_id": string | null,
"title": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "call_sessions"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_field_log_entry":
{ Args: { "p_activity_date": string,"p_activity_type": string,"p_actor_user_id": string,"p_attempts": number,"p_contacts": number,"p_event_id": string,"p_id": string,"p_notes": string,"p_org_id": string,"p_shift_id": string,"p_support_ids": number,"p_volunteers_attended": number }; Returns: {
              "activity_date": string,
"activity_type": string,
"attempts": number,
"contacts": number,
"created_at": string,
"event_id": string | null,
"id": string,
"idempotency_key": string,
"logged_by": string | null,
"notes": string,
"org_id": string,
"shift_id": string | null,
"support_ids": number,
"updated_at": string,
"volunteers_attended": number
            }
                          SetofOptions: {
        from: "*"
        to: "field_log"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_member_capabilities":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_can_call_time": boolean,"p_membership_id": string,"p_org_id": string }; Returns: {
              "can_call_time": boolean,
"created_at": string,
"id": string,
"org_id": string,
"role": string,
"user_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "memberships"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_org_email_settings":
{ Args: { "p_actor_user_id": string,"p_org_id": string,"p_post_shift_followups_enabled": boolean,"p_weekly_digest_enabled": boolean }; Returns: {
              "contact_email": string,
"digest_unsubscribe_key_version": number,
"mailing_address": string | null,
"org_id": string,
"paid_for_by": string | null,
"post_shift_followups_enabled": boolean,
"updated_at": string,
"weekly_digest_enabled": boolean
            }
                          SetofOptions: {
        from: "*"
        to: "org_private_settings"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_recurring_event_series":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_description"?: string,"p_include_detached"?: boolean,"p_new_capacity"?: number,"p_org_id": string,"p_preallocated_manage_tokens"?: Json,"p_series_id": string,"p_time_delta_minutes"?: number,"p_title"?: string,"p_waitlist_enabled"?: boolean }; Returns: Json
                           },
"update_saved_segment":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_description": string,"p_filter_spec": Json,"p_name": string,"p_org_id": string,"p_segment_id": string }; Returns: {
              "created_at": string,
"created_by": string | null,
"description": string,
"filter_spec": NonNullable<Json>,
"id": string,
"name": string,
"org_id": string,
"requires_financial_access": boolean,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "saved_segments"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_shift_debrief":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_debrief_date": string,"p_debrief_id": string,"p_event_id"?: string,"p_field_log_id"?: string,"p_general_notes"?: string,"p_issue_notes"?: string,"p_issue_tags"?: (string)[],"p_org_id": string,"p_shift_id"?: string,"p_standout_volunteers"?: string,"p_turf_blockers"?: string,"p_turnout_vibe": string,"p_ward_precinct"?: string }; Returns: {
              "author_user_id": string | null,
"created_at": string,
"debrief_date": string,
"event_id": string | null,
"field_log_id": string | null,
"general_notes": string,
"id": string,
"issue_notes": string,
"issue_tags": (string)[],
"org_id": string,
"shift_id": string | null,
"standout_volunteers": string,
"turf_blockers": string,
"turnout_vibe": string,
"updated_at": string,
"ward_precinct": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "shift_debriefs"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_shift_settings":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_capacity"?: number,"p_clear_capacity"?: boolean,"p_event_id": string,"p_org_id": string,"p_preallocated_manage_tokens"?: Json,"p_shift_id": string,"p_waitlist_enabled"?: boolean }; Returns: Json
                           },
"update_shift_times":
{ Args: { "p_ends_at": string,"p_org_id": string,"p_shift_id": string,"p_starts_at": string }; Returns: {
              "queued_outbox_count": number,"sequence": number,"shift_id": string
            }[]
                           },
"update_supporter_activity":
{ Args: { "p_activity_id": string,"p_activity_type"?: string,"p_actor_aal": string,"p_actor_user_id": string,"p_amount_cents": number,"p_fulfilled_on"?: string,"p_notes": string,"p_occurred_on": string,"p_org_id": string,"p_person_id": string,"p_status": string,"p_title": string,"p_visibility": string }; Returns: {
              "activity_type": string,
"amount_cents": number | null,
"created_at": string,
"created_by": string | null,
"created_by_person_id": string | null,
"due_at": string | null,
"fulfilled_on": string | null,
"id": string,
"notes": string,
"occurred_on": string,
"org_id": string,
"person_id": string,
"status": string,
"title": string,
"updated_at": string,
"visibility": string
            }
                          SetofOptions: {
        from: "*"
        to: "supporter_activities"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_supporter_person":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_availability"?: (string)[],"p_bad_email"?: boolean,"p_bad_phone"?: boolean,"p_clear_next_action"?: boolean,"p_clear_owner"?: boolean,"p_clear_preferred_contact_method"?: boolean,"p_clear_preferred_language"?: boolean,"p_clear_ward_precinct"?: boolean,"p_do_not_call"?: boolean,"p_do_not_contact"?: boolean,"p_first_name": string,"p_interests"?: (string)[],"p_last_name": string,"p_next_action_at"?: string,"p_notes": string,"p_org_id": string,"p_owner_person_id"?: string,"p_person_id": string,"p_phone": string,"p_pipeline_stage"?: string,"p_preferred_contact_method"?: string,"p_preferred_language"?: string,"p_skills"?: (string)[],"p_ward_precinct"?: string }; Returns: {
              "availability": (string)[],
"bad_email": boolean,
"bad_phone": boolean,
"broadcast_opt_out": boolean,
"broadcast_opt_out_at": string | null,
"created_at": string,
"do_not_call": boolean,
"do_not_call_at": string | null,
"do_not_contact": boolean,
"do_not_contact_at": string | null,
"email": string,
"first_name": string,
"id": string,
"interests": (string)[],
"is_sample": boolean,
"last_name": string,
"next_action_at": string | null,
"next_follow_up_at": string | null,
"next_follow_up_note": string | null,
"notes": string,
"org_id": string,
"owner_person_id": string | null,
"phone": string | null,
"pipeline_stage": string,
"preferred_contact_method": string | null,
"preferred_language": string | null,
"referral_code": string | null,
"referrer_person_id": string | null,
"reminders_opt_out": boolean,
"skills": (string)[],
"sms_consent": boolean,
"source_code": string | null,
"unsubscribe_key_version": number,
"unsubscribe_token_hash": string,
"updated_at": string,
"utm_campaign": string | null,
"utm_medium": string | null,
"utm_source": string | null,
"ward_precinct": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "people"
        isOneToOne: true
        isSetofReturn: false
      } },
"update_supporter_profile_from_portal":
{ Args: { "p_actor_user_id": string,"p_org_id": string,"p_patch": Json }; Returns: Json
                           },
"upsert_org_email_template":
{ Args: { "p_actor_user_id": string,"p_body_template": string,"p_org_id": string,"p_subject_template": string,"p_template_key": string }; Returns: {
              "body_template": string,
"created_at": string,
"id": string,
"org_id": string,
"subject_template": string,
"template_key": string,
"updated_at": string,
"updated_by": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "org_email_templates"
        isOneToOne: true
        isSetofReturn: false
      } },
"upsert_person_external_id":
{ Args: { "p_actor_aal": string,"p_actor_user_id": string,"p_external_id": string,"p_org_id": string,"p_person_id": string,"p_system": string }; Returns: {
              "created_at": string,
"created_by": string | null,
"external_id": string,
"id": string,
"org_id": string,
"person_id": string,
"system": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "person_external_ids"
        isOneToOne: true
        isSetofReturn: false
      } },
"upsert_supporter_from_join_form":
{ Args: { "p_input": Json,"p_org_id": string,"p_person_id": string,"p_unsub_hash": string,"p_unsub_key_ver": number }; Returns: Json
                           },
"upsert_win_plan_settings":
{ Args: { "p_actor_user_id": string,"p_baseline_support_pct": number,"p_campaign_start_date": string,"p_election_date": string,"p_expected_turnout_pct": number,"p_org_id": string,"p_registered_voters": number,"p_support_id_buffer": number,"p_target_contact_rate": number,"p_target_contacts_per_shift": number,"p_target_support_id_rate": number,"p_win_threshold_pct": number }; Returns: {
              "baseline_support_pct": number,
"campaign_start_date": string | null,
"election_date": string,
"expected_turnout_pct": number,
"org_id": string,
"registered_voters": number,
"support_id_buffer": number,
"target_contact_rate": number,
"target_contacts_per_shift": number,
"target_support_id_rate": number,
"updated_at": string,
"updated_by": string | null,
"win_threshold_pct": number
            }
                          SetofOptions: {
        from: "*"
        to: "win_plan_settings"
        isOneToOne: true
        isSetofReturn: false
      } }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
