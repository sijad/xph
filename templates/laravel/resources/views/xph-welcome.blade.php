<!doctype html>
<html lang="{{ str_replace('_', '-', app()->getLocale()) }}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{ $title }}</title>
</head>
<body>
    {{-- Renders resources/views/xph/Welcome.xph; its CSS and JavaScript are added automatically. --}}
    @xph('Welcome', ['title' => $title])
</body>
</html>
