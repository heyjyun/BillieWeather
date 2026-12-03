// Pending shared-book actions stay on their original device and make the selected slot occupied.
export const pendingCloudWrite = `(key GLOB 'cloud_loan_allocation:*' OR (
  key IN ('website_account_categories','website_account_tags','website_user_institutions')
  AND CASE WHEN json_valid(value) THEN json_type(value,'$.data.pending') IS 'object' ELSE 0 END))`;
