<?php
/**
 * Rebel Hounds MC - Chat archives (Owner only).
 *
 *   archive-view.php?action=list          JSON index of every export
 *   archive-view.php?f=<export>/<file>    one file from an export
 *   archive-view.php/<export>/<file>      same, path form (used by <base>)
 *
 * Every archive file is served through this script so nothing under
 * exports/ is fetchable without an owner session. HTML pages get a
 * <base> tag injected so their media keeps loading through this script.
 */

require_once __DIR__ . '/auth-require.php';
requireRole('owner');

// exports live OUTSIDE the web root (private/exports) - nothing is
// fetchable directly; everything goes through this gate
$base = dirname(__DIR__) . '/private/exports';
if (!is_dir($base)) {
    @mkdir($base, 0755, true);
}
$base = realpath($base);
if ($base === false) {
    http_response_code(500);
    echo 'exports dir unavailable';
    exit;
}

header('Cache-Control: private, no-store');

function mimeFor($path) {
    $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
    $map = [
        'html' => 'text/html; charset=utf-8',
        'htm'  => 'text/html; charset=utf-8',
        'css'  => 'text/css',
        'js'   => 'application/javascript',
        'json' => 'application/json',
        'png'  => 'image/png',
        'jpg'  => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'gif'  => 'image/gif',
        'webp' => 'image/webp',
        'svg'  => 'image/svg+xml',
        'mp4'  => 'video/mp4',
        'webm' => 'video/webm',
        'mov'  => 'video/quicktime',
        'mkv'  => 'video/x-matroska',
        'mp3'  => 'audio/mpeg',
        'ogg'  => 'audio/ogg',
        'wav'  => 'audio/wav',
        'txt'  => 'text/plain',
        'zip'  => 'application/zip',
    ];
    return isset($map[$ext]) ? $map[$ext] : 'application/octet-stream';
}

$action = isset($_GET['action']) ? $_GET['action'] : '';

if ($action === 'list') {
    header('Content-Type: application/json; charset=utf-8');
    $index = $base . '/index.json';
    if (is_file($index)) {
        echo file_get_contents($index);
    } else {
        echo json_encode(['exports' => []]);
    }
    exit;
}

/* ---- resolve the requested file: ?f= first, then PATH_INFO ----
   f may be base64url-encoded (preferred: some hosts block URLs that
   contain file extensions) or a plain path. */
$f = isset($_GET['f']) ? rawurldecode($_GET['f']) : '';
if ($f === '' && isset($_SERVER['PATH_INFO'])) {
    $f = rawurldecode($_SERVER['PATH_INFO']);
}
$f = str_replace('\\', '/', $f);
$f = ltrim($f, '/');
if ($f !== '' && preg_match('#^[A-Za-z0-9_-]+$#', $f)) {
    $pad = strlen($f) % 4;
    if ($pad) {
        $f .= str_repeat('=', 4 - $pad);
    }
    $dec = base64_decode(strtr($f, '-_', '+/'), true);
    if ($dec !== false && $dec !== '') {
        $f = str_replace('\\', '/', $dec);
    }
}

if ($f === '' || strpos($f, '..') !== false
        || preg_match('#^[a-zA-Z]:#', $f)) {
    http_response_code(400);
    echo 'bad path';
    exit;
}

$path = realpath($base . DIRECTORY_SEPARATOR . $f);
if ($path === false || strpos($path, $base) !== 0 || !is_file($path)) {
    // <name>.zip with no stored zip: build it from the folder so the
    // Zip link always works (bundles arrive in several parts)
    if (preg_match('#^([A-Za-z0-9][A-Za-z0-9._-]{0,90})\.zip$#', $f, $m)) {
        $dir = $base . DIRECTORY_SEPARATOR . $m[1];
        if (is_dir($dir)) {
            // The zip is built as a temporary copy of the bundle, so
            // measure first: a multi-gigabyte bundle would fill the
            // server's temp space and take the whole host down. The temp
            // copy counts against the hosting account's disk quota, which
            // PHP cannot see, so keep this well under the free space.
            $zipLimit = 250 * 1024 * 1024;
            $it = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator(
                    $dir, FilesystemIterator::SKIP_DOTS),
                RecursiveIteratorIterator::LEAVES_ONLY);
            $items = [];
            $total = 0;
            foreach ($it as $file) {
                if (!$file->isFile()) {
                    continue;
                }
                $total += $file->getSize();
                if ($total > $zipLimit) {
                    break;
                }
                $items[] = $file->getPathname();
            }
            if ($total > $zipLimit) {
                http_response_code(413);
                header('Content-Type: text/plain; charset=utf-8');
                echo 'This archive is too large to download as a single '
                   . 'zip. Open it and save the files you need instead.';
                exit;
            }
            $free = function_exists('disk_free_space')
                ? @disk_free_space(sys_get_temp_dir()) : false;
            if ($free !== false && $free < ($total * 2) + 536870912) {
                http_response_code(503);
                header('Content-Type: text/plain; charset=utf-8');
                echo 'The server is short of temporary space right now. '
                   . 'Try the zip again later, or open the archive.';
                exit;
            }
            $tmp = @tempnam(sys_get_temp_dir(), 'zip');
            if (!is_string($tmp) || $tmp === '') {
                http_response_code(503);
                header('Content-Type: text/plain; charset=utf-8');
                echo 'The server could not prepare the zip right now. '
                   . 'Try again later, or open the archive.';
                exit;
            }
            // remove the temp copy however the request ends (timeout,
            // dropped connection, error) - never leave it behind
            register_shutdown_function(function () use ($tmp) {
                if (!is_string($tmp) || $tmp === '') {
                    return;
                }
                $left = glob($tmp . '.*');
                if (!is_array($left)) {
                    $left = [];
                }
                $left[] = $tmp;
                foreach ($left as $p) {
                    if (is_file($p)) {
                        @unlink($p);
                    }
                }
            });
            if (function_exists('set_time_limit')) {
                @set_time_limit(300);
            }
            $z = new ZipArchive();
            if ($z->open($tmp, ZipArchive::OVERWRITE) === true) {
                foreach ($items as $full) {
                    $rel = str_replace('\\', '/',
                                       substr($full, strlen($dir) + 1));
                    $z->addFile($full, $rel);
                    // media is already compressed: store, do not deflate
                    $z->setCompressionName($rel, ZipArchive::CM_STORE);
                }
                $z->close();
                header('Content-Type: application/zip');
                header('Content-Disposition: attachment; filename="'
                       . $m[1] . '.zip"');
                readfile($tmp);
                exit;
            }
        }
    }
    http_response_code(404);
    echo 'not found';
    exit;
}

$ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
if ($ext === 'html' || $ext === 'htm') {
    // rewrite every relative link to keep loading through this gate -
    // encoded so no file extensions appear in any URL (hosts with strict
    // WAFs reject them)
    $dir = dirname($f);
    if ($dir === '.' || $dir === '') {
        $dir = '';
    }
    $rewrite = function ($m) use ($dir) {
        $u = $m[2];
        // "~" delimiters: the pattern itself contains "#", which ended a
        // "#"-delimited pattern early and made this check fail for every
        // link, so external links were rewritten into dead archive paths
        if ($u === '' ||
                preg_match('~^(https?:|mailto:|data:|javascript:|#)~i',
                           $u)) {
            return $m[0];
        }
        $rel = str_replace('\\', '/', urldecode($u));
        $path = ($dir === '' ? '' : $dir . '/') . $rel;
        $parts = [];
        foreach (explode('/', $path) as $seg) {
            if ($seg === '' || $seg === '.') {
                continue;
            }
            if ($seg === '..') {
                array_pop($parts);
                continue;
            }
            $parts[] = $seg;
        }
        $enc = rtrim(strtr(base64_encode(implode('/', $parts)),
                           '+/', '-_'), '=');
        return $m[1] . '="archive-view.php?f=' . $enc . '"';
    };
    // slim back-link bar so opened archives are not a dead end
    $bar = '<div style="position:sticky;top:0;z-index:99;background:#141013;'
         . 'border-bottom:2px solid #D62D37;padding:11px 18px;'
         . "font-family:'Segoe UI',Arial,sans-serif\">"
         . '<a href="/portal-owner.html" style="color:#ef8a91;'
         . 'text-decoration:none;font-size:13px;letter-spacing:.6px">'
         . '&larr; BACK TO CHAT ARCHIVES</a></div>';
    // Stream the page line by line. The largest exports are bigger than
    // PHP's memory limit, so the file is never loaded whole.
    $fh = fopen($path, 'rb');
    if ($fh === false) {
        http_response_code(500);
        echo 'could not open the archive page';
        exit;
    }
    $probe = fread($fh, 65536);
    $hasBody = is_string($probe)
        && preg_match('/<body[^>]*>/i', $probe) === 1;
    rewind($fh);
    if (function_exists('set_time_limit')) {
        @set_time_limit(300);
    }
    header('Content-Type: text/html; charset=utf-8');
    $barDone = false;
    if (!$hasBody) {
        echo $bar;
        $barDone = true;
    }
    while (($line = fgets($fh)) !== false) {
        $out = preg_replace_callback(
            '/(src|href)\s*=\s*["\']([^"\']+)["\']/i', $rewrite, $line);
        if ($out === null) {
            $out = $line;
        }
        if (!$barDone && preg_match('/<body[^>]*>/i', $out, $bm,
                                    PREG_OFFSET_CAPTURE) === 1) {
            $pos = $bm[0][1] + strlen($bm[0][0]);
            $out = substr($out, 0, $pos) . $bar . substr($out, $pos);
            $barDone = true;
        }
        echo $out;
    }
    fclose($fh);
    exit;
}

header('Content-Type: ' . mimeFor($path));
// Send the file in 1 MB pieces. readfile() failed on files over about
// 500 MB on this host (the PHP worker reset the connection and the
// visitor got a 503); a plain read loop does not.
$fh = fopen($path, 'rb');
if ($fh === false) {
    http_response_code(500);
    echo 'could not open the file';
    exit;
}
if (function_exists('set_time_limit')) {
    @set_time_limit(0);
}
while (ob_get_level() > 0) {
    if (!@ob_end_flush()) {
        break;
    }
}
while (!feof($fh)) {
    $chunk = fread($fh, 1048576);
    if ($chunk === false || $chunk === '') {
        break;
    }
    echo $chunk;
    flush();
}
fclose($fh);
