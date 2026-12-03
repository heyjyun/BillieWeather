export type Choice = { id: string; name: string };
export type RuleFields = {
  tag_id: string;
  merchant_key: string | null;
  category: string | null;
  bank_account_id: string | null;
  project_id: string | null;
  active: boolean;
};
export type Rule = RuleFields & {
  id: string;
  revision?: string;
  tag_name: string;
  bank_account_name: string | null;
  project_name: string | null;
};
export type RuleBook = { tag_rules: Rule[]; tags: Choice[]; accounts: Choice[]; projects: Choice[]; categories: string[] };
export type RuleResult = { applied: number; rule_batch_id: string | null };
export interface RuleBackend {
  read(): Promise<RuleBook>;
  save(id: string | null, fields: RuleFields, revision?: string): Promise<RuleResult>;
  remove(id: string, revision?: string): Promise<void>;
  undo(id: string): Promise<void>;
}
