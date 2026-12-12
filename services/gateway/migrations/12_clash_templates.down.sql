ALTER TABLE gateway_user_shares
    DROP COLUMN IF EXISTS clash_template_id;

DROP TABLE IF EXISTS gateway_clash_templates;
