<?php
require __DIR__ . '/dist/xph.php';
// Register every page component before styles() so its dependencies' CSS is included.
$renderer = \Xph\renderer(['Page']);
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>xph</title>
	<?php echo $renderer->styles(); ?>
</head>
<body>
	<?php echo $renderer->render('Page', [
		'title' => 'Hello from xph',
		'items' => ['Typed props', 'Scoped CSS', 'Plain PHP'],
	]); ?>
	<?php echo $renderer->scripts(); ?>
</body>
</html>
