UPDATE gateway_device_aliases
SET router_comment = 's-ui 代理入站 (10.0.10.4)',
    updated_at = NOW()
WHERE ip = '127.0.0.1' AND router_comment = 'Hysteria2 独立入站 (28585)';
