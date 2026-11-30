<?php
/**
 * Rebel Hounds MC - chat archive upload endpoint.
 *
 * GET  /api-upload.php?ping=1   -> {"ok":true,"php":...,"zip":...} (health)
 * POST /api-upload.php          multipart form:
 *     secret  - the shared upload secret (see RHMC-Project-Details)
 *     name    - the bundle folder name (letters, digits, dashes only)
 *     file    - the bundle as a zip
 *
 * The zip is unpacked into private/exports/<name>/ - outside the web root,
 * so nothing here is fetchable directly. archive-view.php serves it to the
 * Owner account only. The same folder holds index.json for the Owner
 * Overview's Chat Archives tab.
 */

error_reporting(E_ALL);
ini_set('display_errors', '0');

$SECRET = 'RHX7-upload-9f3c2b8e41d6';   // shared with the bot's config

// big bundles unpack slowly - this endpoint has no execution cap
set_time_limit(0);
@ini_set('memory_limit', '512M');

function fail($code, $msg) {
    http_response_code($code);
    header('Content-Type: application/json');
    echo json_encode(['error' => $msg]);
    exit;
}

function wipe_dir($dir) {
    foreach (scandir($dir) as $it) {
        if ($it === '.' || $it === '..') {
            continue;
        }
        $p = $dir . '/' . $it;
        if (is_dir($p)) {
            wipe_dir($p);
            @rmdir($p);
        } else {
            @unlink($p);
        }
    }
}

try {
    if ($_SERVER['REQUEST_METHOD'] === 'GET' &&
            (isset($_GET['ping']) || isset($_GET['action']))) {
        header('Content-Type: application/json');
        echo json_encode([
            'ok' => true,
            'php' => PHP_VERSION,
            'zip' => class_exists('ZipArchive'),
        ]);
        exit;
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        fail(405, 'post only');
    }
    $given = isset($_POST['secret']) ? (string)$_POST['secret'] : '';
    if ($given === '' || !hash_equals($SECRET, $given)) {
        fail(403, 'bad secret');
    }
    if (!class_exists('ZipArchive')) {
        fail(500, 'zip extension missing on this PHP');
    }
    $name = isset($_POST['name']) ? (string)$_POST['name'] : '';
    if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]{0,90}$/', $name)) {
        fail(400, 'bad name');
    }
    if (!isset($_FILES['file']) ||
            $_FILES['file']['error'] !== UPLOAD_ERR_OK) {
        fail(400, 'no file');
    }

    $base = dirname(__DIR__) . '/private/exports';
    if (!is_dir($base)) {
        @mkdir($base, 0755, true);
    }
    $target = $base . '/' . $name;
    if (!is_dir($target)) {
        @mkdir($target, 0755, true);
    }
    // fresh=1 replaces a previous bundle of the same name
    if ((isset($_POST['fresh']) ? $_POST['fresh'] : '') === '1') {
        wipe_dir($target);
    }

    $count = 0;
    $mode = isset($_POST['mode']) ? (string)$_POST['mode'] : 'zip';
    if ($mode === 'file') {
        // one chunk of a big file, appended in order (offset must match
        // the current size on disk)
        $path = isset($_POST['path']) ? (string)$_POST['path'] : '';
        $offset = (int)(isset($_POST['offset']) ? $_POST['offset'] : -1);
        if ($path === '' || strpos($path, '..') !== false
                || !preg_match('#^[A-Za-z0-9._ \-/]+$#', $path)
                || substr($path, -1) === '/') {
            fail(400, 'bad path');
        }
        $dest = $target . '/' . $path;
        $cur = is_file($dest) ? (int)filesize($dest) : 0;
        if ($offset !== $cur) {
            fail(400, 'bad offset');
        }
        $data = file_get_contents($_FILES['file']['tmp_name']);
        if ($data === false) {
            fail(400, 'no data');
        }
        @mkdir(dirname($dest), 0755, true);
        file_put_contents($dest, $data, FILE_APPEND);
        $count = 1;
    } else {

    $zip = new ZipArchive();
    if ($zip->open($_FILES['file']['tmp_name']) !== true) {
        fail(400, 'bad zip');
    }
    $count = 0;
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $entry = $zip->getNameIndex($i);
        if ($entry === false) {
            continue;
        }
        $rel = str_replace('\\', '/', $entry);
        if ($rel === '' || strpos($rel, '..') !== false) {
            continue;
        }
        $dest = $target . '/' . $rel;
        if (substr($rel, -1) === '/') {
            @mkdir($dest, 0755, true);
            continue;
        }
        @mkdir(dirname($dest), 0755, true);
        $data = $zip->getFromIndex($i);
        if ($data !== false) {
            file_put_contents($dest, $data);
            $count++;
        }
    }
    $zip->close();

    }

    // keep the Owner page's index current
    $index = [];
    $indexPath = $base . '/index.json';
    if (is_file($indexPath)) {
        $prev = json_decode((string)file_get_contents($indexPath), true);
        if (isset($prev['exports']) && is_array($prev['exports'])) {
            $index = $prev['exports'];
        }
    }
    $d = (int)(isset($_POST['date']) ? $_POST['date'] : time());
    if ($d > 0 && $d < 1000000000000) {
        $d = $d * 1000;               // seconds -> milliseconds
    }
    $entry = [
        'name' => $name,
        'zip' => $name . '.zip',
        'date' => $d,
        'title' => (string)(isset($_POST['title']) ? $_POST['title'] : $name),
        'messages' => (int)(isset($_POST['messages']) ? $_POST['messages'] : 0),
        'media' => (int)(isset($_POST['media']) ? $_POST['media'] : 0),
    ];
    $kept = [];
    foreach ($index as $e) {
        if ((is_array($e) ? ($e['name'] ?? '') : '') !== $name) {
            $kept[] = $e;
        }
    }
    array_unshift($kept, $entry);
    file_put_contents($indexPath, json_encode(['exports' => $kept],
                                             JSON_PRETTY_PRINT));

    header('Content-Type: application/json');
    echo json_encode(['ok' => true, 'name' => $name, 'files' => $count]);
} catch (Throwable $t) {
    fail(500, 'exception: ' . $t->getMessage());
}
