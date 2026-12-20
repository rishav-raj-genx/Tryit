export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {

  "public": {
          Tables: {
            "profiles": {
                  Row: {
                    "display_name": string,"github_id": string,"github_username": string
                  }
                  ComputedFields: never
                  Insert: {
                    "display_name": string,"github_id": string,"github_username": string
                  }
                  Update: {
                    "display_name"?: string,"github_id"?: string,"github_username"?: string
                  }
                  Relationships: [

                  ]
                }
          }
          Views: {
            "project_listings": {
                  Row: {
                    "description": string,"first_published_at": string | null,"live_url": string,"maker_display_name": string,"maker_github_id": string,"maker_github_username": string,"project_id": string,"repository_url": string | null,"tagline": string,"tags": (string)[],"title": string
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"project_screenshots": {
                  Row: {
                    "alt": string,"display_height": number | null,"display_width": number | null,"image_id": string,"position": number,"project_id": string,"thumbnail_height": number | null,"thumbnail_width": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "project_images_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "project_listings"
      referencedColumns: ["project_id"]
    }
                  ]
                }
          }
          Functions: {
            "activate_github_account":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_action_reviews":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_moderate":
{ Args: { "input": Json }; Returns: Json
                           },
"admin_moderation_state":
{ Args: { "target_id": string,"target_type": string }; Returns: Json
                           },
"admin_report_case":
{ Args: { "case_id": string }; Returns: Json
                           },
"admin_report_queue":
{ Args: { "input": Json }; Returns: Json
                           },
"admin_report_target":
{ Args: { "target_id": string,"target_type": string }; Returns: Json
                           },
"admin_start_report_review":
{ Args: { "input": Json }; Returns: Json
                           },
"admit_project_repository":
{ Args: { "input": Json }; Returns: string
                           },
"admit_repository":
{ Args: { "input": Json }; Returns: string
                           },
"assert_media_writes_open":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"claim_image_cleanup":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"claim_project_image":
{ Args: { "image_id": string }; Returns: Json
                           },
"claim_repository":
{ Args: { "ticket_id": string }; Returns: Json
                           },
"close_own_account":
{ Args: { "confirmation": string }; Returns: Json
                           },
"complete_project_image":
{ Args: { "input": Json }; Returns: Json
                           },
"complete_project_repository":
{ Args: { "ticket_id": string }; Returns: Json
                           },
"fail_project_image":
{ Args: { "image_id": string }; Returns: boolean
                           },
"finish_image_cleanup":
{ Args: { "image_id": string,"lease_id": string,"succeeded": boolean }; Returns: boolean
                           },
"finish_repository":
{ Args: { "job_id": string,"result": Json }; Returns: Json
                           },
"get_account_privacy":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_account_requests":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_comment_thread":
{ Args: { "comment_id": string,"project_id": string }; Returns: Json
                           },
"get_inbox_unread":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_maker_rankings":
{ Args: { "input": Json }; Returns: Json
                           },
"get_maker_recognition":
{ Args: { "input": Json }; Returns: Json
                           },
"get_operating_status":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_own_profile":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_own_project":
{ Args: { "project_id": string }; Returns: Json
                           },
"get_own_project_images":
{ Args: { "project_id": string }; Returns: Json
                           },
"get_project_engagement":
{ Args: { "project_id": string }; Returns: Json
                           },
"get_project_rankings":
{ Args: { "input": Json }; Returns: Json
                           },
"get_project_repository":
{ Args: { "project_id": string }; Returns: Json
                           },
"get_public_project":
{ Args: { "project_id": string }; Returns: Json
                           },
"list_action_notices":
{ Args: { "input": Json }; Returns: Json
                           },
"list_inbox":
{ Args: { "input": Json }; Returns: Json
                           },
"list_own_projects":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"list_project_comments":
{ Args: { "input": Json }; Returns: Json
                           },
"list_public_projects":
{ Args: { "input": Json }; Returns: Json
                           },
"mark_notice_read":
{ Args: { "notice_id": string }; Returns: boolean
                           },
"mutate_comment":
{ Args: { "input": Json }; Returns: Json
                           },
"mutate_project":
{ Args: { "input": Json }; Returns: Json
                           },
"observe_repository_quota":
{ Args: { "job_id": string,"observation": Json }; Returns: undefined
                           },
"own_image_target":
{ Args: { "image_id": string,"variant": string }; Returns: Json
                           },
"public_image_target":
{ Args: { "image_id": string,"variant": string }; Returns: Json
                           },
"record_project_click":
{ Args: { "project_id": string }; Returns: boolean
                           },
"remove_project_image":
{ Args: { "input": Json }; Returns: boolean
                           },
"request_action_review":
{ Args: { "input": Json }; Returns: Json
                           },
"reserve_project_image":
{ Args: { "input": Json }; Returns: Json
                           },
"reserve_repository_attempt":
{ Args: { "job_id": string }; Returns: boolean
                           },
"respond_action_review":
{ Args: { "input": Json }; Returns: Json
                           },
"revoke_own_sessions":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"set_project_vote":
{ Args: { "input": Json }; Returns: Json
                           },
"submit_account_request":
{ Args: { "input": Json }; Returns: Json
                           },
"submit_report":
{ Args: { "input": Json }; Returns: Json
                           },
"submit_safety_report":
{ Args: { "input": Json,"source_key": string }; Returns: Json
                           },
"update_display_name":
{ Args: { "input": Json }; Returns: Json
                           }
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
  "public": {
          Enums: {

          }
        }
} as const
