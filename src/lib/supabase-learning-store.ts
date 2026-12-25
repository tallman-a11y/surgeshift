import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  LearningStore,
  FeedbackEntry,
  OutcomeRecord,
  UserPreferences,
} from "@allshift/core";
import { mayLearnFrom } from "@/lib/learning-consent-server";

/** The one kind of outcome an account's own Performance page reads back (its calibration). */
const OWN_VIEW_PREDICTION = "opportunity_score";

export class SupabaseLearningStore implements LearningStore {
  constructor(private readonly supabase: SupabaseClient) {}

  /**
   * A learning signal (see src/lib/learning.ts): written only with the account's yes.
   * Null with no yes, which the brain already treats as "nothing recorded".
   */
  async recordFeedback(entry: FeedbackEntry): Promise<string | null> {
    if (!(await mayLearnFrom(entry.userId, this.supabase))) return null;
    const { data, error } = await this.supabase
      .from("shift_feedback")
      .insert({
        user_id: entry.userId,
        message_id: entry.messageId ?? null,
        signal: entry.signal,
        original_text: entry.originalText,
        edited_text: entry.editedText ?? null,
        user_message: entry.userMessage ?? null,
        domain: entry.domain ?? "surgeshift",
        metadata: entry.metadata ?? null,
      })
      .select("id")
      .single();

    if (error) return null;
    return (data as { id: string }).id;
  }

  /**
   * The account's own Performance page reads its opportunity_score rows, so those are kept
   * for every account (as the outcomes cron's are). Any other outcome has no reader of the
   * account's own: it is a learning signal and waits for a yes.
   */
  async recordOutcome(record: OutcomeRecord): Promise<void> {
    if (
      record.predictionType !== OWN_VIEW_PREDICTION &&
      !(await mayLearnFrom(record.userId, this.supabase))
    ) return;
    await this.supabase.from("shift_learning_outcomes").insert({
      user_id: record.userId,
      prediction_type: record.predictionType,
      prediction_id: record.predictionId,
      predicted_value: record.predictedValue,
      actual_value: record.actualValue ?? null,
      resolved_at: record.resolvedAt ?? null,
      domain: record.domain ?? "surgeshift",
    });
  }

  /** One account's own rows, for that same account's answers: not gated. */
  async getPreferences(
    userId: string,
    domain?: string,
  ): Promise<UserPreferences | null> {
    let query = this.supabase
      .from("shift_feedback")
      .select("signal, edited_text")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (domain) query = query.eq("domain", domain);

    const { data } = await query;
    const rows =
      (data as Array<{ signal: string; edited_text: string | null }>) ?? [];

    const total = rows.length;
    if (total === 0) return null;

    const accepted = rows.filter((r) => r.signal === "accept").length;
    const edited = rows.filter((r) => r.signal === "edit").length;
    const acceptanceRate = accepted / total;
    const responseStyle: UserPreferences["responseStyle"] =
      edited / total > 0.4 ? "concise" : acceptanceRate > 0.7 ? "detailed" : "standard";

    return {
      acceptanceRate,
      responseStyle,
      topAcceptedDomains: domain ? [domain] : ["surgeshift"],
      avoidNotes: [],
      customInstructions: "",
    };
  }
}
