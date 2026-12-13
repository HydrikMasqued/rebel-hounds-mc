<?php
/**
 * Rebel Hounds MC - blog announcement config endpoint.
 *
 * Stores the Discord channel where the website announces new blog posts.
 * Two ways to set it, both write the same record:
 *   - Owner panel -> Settings (session auth)
 *   - Deimos bot /blogchannel command (shared secret header)
 *
 * GET  /api-blog-config.php   -> { channel_id, enabled, ping }
 * POST /api-blog-config.php   -> { channel_id?, enabled?, ping? } (merge)
 *
 * Auth: owner session OR header x-blog-secret matching the shared secret
 * (discord-config.php 'blog_config_secret'; default matches the secret the
 * Deimos bot already carries in its config.json exports.upload_secret).
 */
require __DIR__ . '/db.php';
require __DIR__ . '/auth-require.php';
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

function blog_config_secret() {
    $secret = 'RHX7-upload-9f3c2b8e41d6';
    $file = __DIR__ . '/discord-config.php';
    if (is_readable($file)) {
        $custom = require $file;
        if (is_array($custom) && !empty($custom['blog_config_secret'])) {
            $secret = (string)$custom['blog_config_secret'];
        }
    }
    return $secret;
}

$given = isset($_SERVER['HTTP_X_BLOG_SECRET']) ? (string)$_SERVER['HTTP_X_BLOG_SECRET'] : '';
$isBot = $given !== '' && hash_equals(blog_config_secret(), $given);
$isOwner = isLoggedIn() && getRoleLevel() >= 4;
if (!$isBot && !$isOwner) {
    http_response_code(401);
    echo json_encode(['error' => 'unauthorized']);
    exit;
}

try {
    $pdo = db();
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS site_settings (" .
        "k VARCHAR(64) NOT NULL PRIMARY KEY, " .
        "v JSON NOT NULL, " .
        "updated BIGINT NOT NULL DEFAULT 0" .
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
    );
} catch (PDOException $e) {
    error_log('blog config db unavailable: ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'db_unavailable']);
    exit;
}

function blog_config_get($pdo) {
    $cfg = ['channel_id' => '', 'enabled' => true, 'ping' => '@everyone'];
    try {
        $stmt = $pdo->prepare('SELECT v FROM site_settings WHERE k = :k');
        $stmt->execute([':k' => 'blog']);
        $row = $stmt->fetch();
        if ($row) {
            $v = json_decode($row['v'], true);
            if (is_array($v)) $cfg = array_merge($cfg, $v);
        }
    } catch (Exception $e) { /* fall back to defaults */ }
    return $cfg;
}

function blog_config_public($cfg) {
    return [
        'channel_id' => (string)($cfg['channel_id'] ?? ''),
        'enabled' => !empty($cfg['enabled']),
        'ping' => (string)($cfg['ping'] ?? '@everyone'),
    ];
}

// How the announcement bot token resolves - shown in the owner panel so a
// missing token is obvious. Never returns the token itself.
function blog_token_status($pdo) {
    try {
        require_once __DIR__ . '/discord-notify.php';
        $s = discord_blog_settings($pdo);
        return [
            'configured' => $s['bot_token'] !== '',
            'source' => $s['token_source'] ?: 'none',
        ];
    } catch (Exception $e) {
        return ['configured' => false, 'source' => 'none'];
    }
}

$m = $_SERVER['REQUEST_METHOD'];

if ($m === 'GET') {
    $out = blog_config_public(blog_config_get($pdo));
    if ($isOwner) $out['token'] = blog_token_status($pdo);
    echo json_encode($out);
    exit;
}

if ($m === 'POST') {
    $raw = file_get_contents('php://input');
    if (strlen($raw) > 64 * 1024) { http_response_code(413); echo json_encode(['error' => 'too_large']); exit; }
    $body = json_decode($raw, true);
    if (!is_array($body)) { http_response_code(400); echo json_encode(['error' => 'invalid_json']); exit; }

    // End-to-end test: send a real announcement through the live pipeline.
    if (!empty($body['test'])) {
        require_once __DIR__ . '/discord-notify.php';
        $r = discord_blog_ping(
            'Blog announcements test',
            'If you can read this, new blog posts from the website will be announced here.',
            discord_site_url() . '/blog',
            'Rebel Hounds MC',
            $pdo,
            true
        );
        jout(['success' => !empty($r['sent']), 'detail' => $r]);
    }

    $cfg = blog_config_get($pdo);
    if (isset($body['channel_id'])) $cfg['channel_id'] = trim((string)$body['channel_id']);
    if (isset($body['enabled'])) $cfg['enabled'] = (bool)$body['enabled'];
    if (isset($body['ping'])) {
        $ping = trim((string)$body['ping']);
        if (function_exists('mb_substr')) $ping = mb_substr($ping, 0, 60); else $ping = substr($ping, 0, 60);
        $cfg['ping'] = $ping;
    }

    $stmt = $pdo->prepare(
        'INSERT INTO site_settings (k, v, updated) VALUES (:k, :v, :u) ' .
        'ON DUPLICATE KEY UPDATE v = VALUES(v), updated = VALUES(updated)'
    );
    $stmt->execute([':k' => 'blog', ':v' => json_encode($cfg, JSON_UNESCAPED_SLASHES), ':u' => time()]);

    // Write-only bot token. Stored separately and never returned by any API;
    // blank clears it (falls back to discord-config.php / bot-api/.env).
    if (isset($body['bot_token'])) {
        $token = trim((string)$body['bot_token']);
        if ($token === '') {
            $stmt->execute([':k' => 'blog_secret', ':v' => json_encode(['bot_token' => '']), ':u' => time()]);
        } else {
            if (strlen($token) < 20) jerr('That does not look like a bot token');
            $stmt->execute([':k' => 'blog_secret', ':v' => json_encode(['bot_token' => $token]), ':u' => time()]);
        }
    }

    // Log the change (non-fatal).
    try {
        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS site_logs (" .
            "id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, ts BIGINT NOT NULL DEFAULT 0, " .
            "username VARCHAR(64) NOT NULL DEFAULT '', role VARCHAR(16) NOT NULL DEFAULT '', " .
            "action VARCHAR(64) NOT NULL DEFAULT '', store_key VARCHAR(64) NOT NULL DEFAULT '', " .
            "detail TEXT, ip VARCHAR(45) NOT NULL DEFAULT '') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
        );
        $logStmt = $pdo->prepare('INSERT INTO site_logs (ts, username, role, action, store_key, detail, ip) VALUES (:ts, :u, :r, :a, :k, :d, :i)');
        $logStmt->execute([
            ':ts' => (int)(time() * 1000),
            ':u' => $isBot ? 'deimos-bot' : ($_SESSION['rh_username'] ?? ''),
            ':r' => $isBot ? 'bot' : ($_SESSION['rh_role'] ?? ''),
            ':a' => 'blog_channel_set',
            ':k' => 'blog',
            ':d' => 'channel=' . ($cfg['channel_id'] === '' ? '(none)' : $cfg['channel_id']) . ' enabled=' . (!empty($cfg['enabled']) ? 'yes' : 'no'),
            ':i' => $_SERVER['REMOTE_ADDR'] ?? ''
        ]);
    } catch (Exception $e) { /* logging failure is non-fatal */ }

    echo json_encode(['success' => true, 'config' => blog_config_public($cfg)]);
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'method_not_allowed']);
