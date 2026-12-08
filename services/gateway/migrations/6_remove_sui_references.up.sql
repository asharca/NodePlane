UPDATE gateway_device_aliases
SET router_comment = 'Hysteria2 独立入站 (28585)',
    updated_at = NOW()
WHERE ip = '127.0.0.1' AND router_comment ILIKE '%s-ui%';

DELETE FROM proxy_account_minute_stats
WHERE source = 's-ui';

UPDATE gateway_user_shares
SET bound_proxy_source = '',
    updated_at = NOW()
WHERE bound_proxy_source = 's-ui';
