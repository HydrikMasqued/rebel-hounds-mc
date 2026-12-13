<?php
// Shared Discord helper for Rebel Hounds MC.
//
// Blog announcements go out AS THE DEIMOS BOT through Discord REST when a
// bot token and channel are configured, and fall back to a channel webhook
// when they are not. Never throws - all failures return arrays so publishing
// flows are never broken by Discord outages or missing config.
//
// Resolution order for the announcement channel (site_settings wins):
//   1. site_settings k='blog'  (website Settings page or the bot's
//      /blogchannel command - both write the same record)
//   2. discord-config.php keys blog_channel_id / blog_ping / blog_bot_token
//   3. bot-api/.env DEIMOS_BOT_TOKEN on the same server (out-of-the-box
//      on the VPS where bot-api is deployed)

require_once __DIR__ . '/db.php';

function discord_config() {
    static $cfg = null;
    if ($cfg !== null) return $cfg;
    $cfg = [
        'blog_webhook' => '',
        'blog_ping' => '@everyone',
        'blog_enabled' => true,
        'blog_channel_id' => '',
        'blog_bot_token' => '',
        'blog_config_secret' => '',
        'site_url' => 'https://rebelhoundsmcfivem.com',
    ];
    $file = __DIR__ . '/discord-config.php';
    if (is_readable($file)) {
        $custom = require $file;
        if (is_array($custom)) {
            foreach ($custom as $k => $v) $cfg[$k] = $v;
        }
    }
    return $cfg;
}

function discord_site_url() {
    $cfg = discord_config();
    return rtrim($cfg['site_url'], '/');
}

// ---- blog announcement settings (website UI / bot command) ----

function discord_blog_settings($pdo = null) {
    $cfg = discord_config();
    $s = [
        'channel_id' => trim((string)$cfg['blog_channel_id']),
        'ping' => (string)$cfg['blog_ping'],
        'enabled' => (bool)$cfg['blog_enabled'],
        'bot_token' => trim((string)$cfg['blog_bot_token']),
        'token_source' => $cfg['blog_bot_token'] !== '' ? 'discord-config.php' : '',
        'webhook' => trim((string)$cfg['blog_webhook']),
    ];

    // site_settings k='blog' overrides the file config.
    try {
        if ($pdo === null && function_exists('db')) $pdo = db();
        if ($pdo) {
            $pdo->exec(
                "CREATE TABLE IF NOT EXISTS site_settings (" .
                "k VARCHAR(64) NOT NULL PRIMARY KEY, v JSON NOT NULL, " .
                "updated BIGINT NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
            );
            $stmt = $pdo->prepare('SELECT v FROM site_settings WHERE k = :k');
            $stmt->execute([':k' => 'blog']);
            $row = $stmt->fetch();
            if ($row) {
                $v = json_decode($row['v'], true);
                if (is_array($v)) {
                    if (isset($v['channel_id'])) $s['channel_id'] = trim((string)$v['channel_id']);
                    if (isset($v['ping'])) $s['ping'] = (string)$v['ping'];
                    if (array_key_exists('enabled', $v)) $s['enabled'] = (bool)$v['enabled'];
                }
            }
            // Write-only bot token (set from the owner panel, never returned
            // by any API) overrides the file config when present.
            $stmt->execute([':k' => 'blog_secret']);
            $row = $stmt->fetch();
            if ($row) {
                $v = json_decode($row['v'], true);
                if (is_array($v) && !empty($v['bot_token'])) {
                    $s['bot_token'] = trim((string)$v['bot_token']);
                    $s['token_source'] = 'site settings';
                }
            }
        }
    } catch (Exception $e) { /* fall back to file config */ }

    // Last resort: bot-api/.env on the same server.
    if ($s['bot_token'] === '') {
        $envFile = __DIR__ . '/bot-api/.env';
        if (is_readable($envFile)) {
            foreach (file($envFile) as $line) {
                if (strpos($line, 'DEIMOS_BOT_TOKEN=') === 0) {
                    $s['bot_token'] = trim(substr($line, strlen('DEIMOS_BOT_TOKEN=')));
                    $s['token_source'] = 'bot-api/.env';
                    break;
                }
            }
        }
    }
    return $s;
}

// ---- transport helpers ----

function discord_send_json($url, array $payload, array $headers) {
    $json = json_encode($payload, JSON_UNESCAPED_SLASHES);
    if ($json === false) return ['sent' => false, 'reason' => 'encode_failed'];

    // Prefer cURL with short timeouts so publishing never hangs.
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $json);
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 3);
        curl_setopt($ch, CURLOPT_TIMEOUT, 6);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        if ($resp === false) return ['sent' => false, 'reason' => 'curl_error: ' . $err];
        if ($code < 200 || $code >= 300) return ['sent' => false, 'reason' => 'http_' . $code . ': ' . substr((string)$resp, 0, 200)];
        return ['sent' => true];
    }

    // Fallback: PHP streams.
    $ctx = stream_context_create([
        'http' => [
            'method' => 'POST',
            'header' => implode("\r\n", $headers) . "\r\n",
            'content' => $json,
            'timeout' => 6,
            'ignore_errors' => true,
        ],
    ]);
    $resp = @file_get_contents($url, false, $ctx);
    if ($resp === false) return ['sent' => false, 'reason' => 'stream_failed'];
    return ['sent' => true];
}

function discord_send_webhook($webhookUrl, array $payload) {
    return discord_send_json($webhookUrl, $payload, ['Content-Type: application/json']);
}

// Posts a message to a channel through Discord REST using the bot token, so
// the announcement appears in the Deimos Bot's own name.
function discord_send_as_bot($token, $channelId, array $payload) {
    $token = trim((string)$token);
    $channelId = trim((string)$channelId);
    if ($token === '' || !preg_match('/^\d{15,22}$/', $channelId)) {
        return ['sent' => false, 'reason' => 'no_bot_channel_configured'];
    }
    $url = 'https://discord.com/api/v10/channels/' . rawurlencode($channelId) . '/messages';
    return discord_send_json($url, $payload, [
        'Content-Type: application/json',
        'Authorization: Bot ' . $token,
        'User-Agent: RHMC-Website (rebelhoundsmcfivem.com, 1.0)',
    ]);
}

function discord_plain_text($html, $max = 300) {
    $t = trim(preg_replace('/\s+/', ' ', strip_tags((string)$html)));
    if (strlen($t) > $max) $t = substr($t, 0, $max - 3) . '...';
    return $t;
}

// Posts a "new blog" announcement embed. Returns ['sent' => bool, ...].
// Tries the Deimos Bot first (channel from settings), then the webhook.
// $force sends even when announcements are disabled (used by test pings).
function discord_blog_ping($title, $excerpt, $postUrl, $author, $pdo = null, $force = false) {
    $s = discord_blog_settings($pdo);
    if (empty($s['enabled']) && !$force) return ['sent' => false, 'reason' => 'disabled', 'via' => 'none'];

    $title = discord_plain_text($title, 250);
    if ($title === '') $title = 'New blog post';
    $desc = discord_plain_text($excerpt, 300);
    $author = discord_plain_text($author, 100);
    if ($author === '') $author = 'Rebel Hounds MC';

    $ping = trim((string)$s['ping']);
    $content = $ping !== '' ? $ping . ' - a new club blog post is live.' : 'A new club blog post is live.';

    $payload = [
        'content' => $content,
        'allowed_mentions' => ['parse' => ['everyone', 'roles']],
        'embeds' => [[
            'title' => $title,
            'description' => $desc,
            'url' => $postUrl,
            'color' => hexdec('c0392b'),
            'author' => ['name' => $author],
            'footer' => ['text' => 'Rebel Hounds MC'],
            'timestamp' => gmdate('c'),
        ]],
    ];

    if ($s['bot_token'] !== '' && $s['channel_id'] !== '') {
        $r = discord_send_as_bot($s['bot_token'], $s['channel_id'], $payload);
        if (!empty($r['sent'])) return ['sent' => true, 'via' => 'bot', 'token_source' => $s['token_source']];
        // Bot path failed: fall through to the webhook if one exists.
        if ($s['webhook'] === '') return ['sent' => false, 'reason' => $r['reason'], 'via' => 'bot', 'token_source' => $s['token_source']];
    }

    if ($s['webhook'] === '') {
        $why = ($s['bot_token'] === '') ? 'no_bot_token_configured' : 'no_channel_configured';
        return ['sent' => false, 'reason' => $why, 'via' => 'none', 'token_source' => $s['token_source']];
    }
    $r = discord_send_webhook($s['webhook'], $payload);
    $r['via'] = 'webhook';
    return $r;
}
