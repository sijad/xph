// Smooth scrolling. Code blocks keep their own sideways scrolling.
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
let lenis;
const setSmoothScroll = () => {
	lenis?.destroy();
	lenis =
		window.Lenis && !lessMotion.matches
			? new Lenis({
					autoRaf: true,
					lerp: 0.125,
					syncTouch: true,
					allowNestedScroll: true,
				})
			: undefined;
};
setSmoothScroll();
lessMotion.addEventListener('change', setSmoothScroll);
// Glide to links within the page. Left alone, the browser would jump there first.
document.addEventListener('click', (event) => {
	const link = event.target.closest('a[href^="#"]');
	if (!lenis || !link || event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
	const target = document.getElementById(link.hash.slice(1));
	if (!target) return;
	event.preventDefault();
	if (link.hash !== location.hash) history.pushState(null, '', link.hash);
	lenis.scrollTo(target, {
		offset: -parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0,
	});
	// Continue keyboard navigation from the target, as a normal link does.
	target.setAttribute('tabindex', '-1');
	target.focus({ preventScroll: true });
});
// The fixed menu slides away while the page scrolls down, comes back as soon as it
// scrolls up, and marks the link of the section being read.
const header = document.querySelector('.header');
const menuLinks = [...header.querySelectorAll('nav a')].map((link) => ({
	link,
	section: document.getElementById(link.hash.slice(1)),
}));
let lastHeaderScroll = scrollY;
let menuFrame;
const updateMenu = () => {
	menuFrame = 0;
	const y = scrollY;
	if (y !== lastHeaderScroll)
		header.classList.toggle('menu-hidden', y > 200 && y > lastHeaderScroll);
	lastHeaderScroll = y;
	// The section crossing a line a third of the way down the screen counts as being read.
	const line = innerHeight / 3;
	for (const { link, section } of menuLinks) {
		const box = section?.getBoundingClientRect();
		if (box && box.top <= line && box.bottom > line) link.setAttribute('aria-current', 'true');
		else link.removeAttribute('aria-current');
	}
};
const queueMenu = () => (menuFrame ||= requestAnimationFrame(updateMenu));
addEventListener('scroll', queueMenu, { passive: true });
addEventListener('resize', queueMenu);
updateMenu();

const moveBy = (distance) => {
	if (!distance) return;
	if (!lenis) return scrollBy({ top: distance, behavior: 'instant' });
	lenis.resize();
	lenis.scrollTo(scrollY + distance, { immediate: true });
};

for (const button of document.querySelectorAll('[data-copy]')) {
	button.addEventListener('click', async () => {
		const source = button.closest('.code-block, .command').querySelector('pre code, :scope > code');
		const status = document.querySelector('#copy-status');
		try {
			await navigator.clipboard.writeText(source.textContent);
			button.textContent = 'Copied!';
			status.textContent = 'Code copied to clipboard.';
		} catch {
			button.textContent = 'Select code';
			const selection = window.getSelection();
			const range = document.createRange();
			range.selectNodeContents(source);
			selection.removeAllRanges();
			selection.addRange(range);
			status.textContent = 'Code selected. Use your keyboard to copy it.';
		}
		setTimeout(() => {
			button.textContent = 'Copy';
		}, 2000);
	});
}

const tickerTrack = document.querySelector('.feature-ticker-track');
if (tickerTrack) {
	const group = tickerTrack.querySelector('.feature-ticker-group');
	const originalItems = [...group.children].map((item) => item.cloneNode(true));
	const fillTicker = () => {
		while (group.scrollWidth < tickerTrack.clientWidth) {
			for (const item of originalItems) {
				const copy = item.cloneNode(true);
				copy.setAttribute('aria-hidden', 'true');
				group.append(copy);
			}
		}
		const duplicate = group.cloneNode(true);
		duplicate.setAttribute('aria-hidden', 'true');
		tickerTrack.lastElementChild.replaceWith(duplicate);
	};
	new ResizeObserver(fillTicker).observe(tickerTrack);
	document.fonts.ready.then(fillTicker);

	// It drifts on its own, speeds up while the page scrolls, and turns with the scroll direction.
	let x = 0;
	let direction = 1;
	let lastScroll = scrollY;
	let last = 0;
	let request = 0;
	const tick = (now) => {
		request = requestAnimationFrame(tick);
		// Firefox can run two frames with the same time (after a click that scrolls, for one).
		// With no time passed, wait for the next frame: dividing by zero would make x NaN for good.
		if (last && now <= last) return;
		const frames = last ? Math.min((now - last) / (1000 / 60), 4) : 1;
		last = now;
		const moved = scrollY - lastScroll;
		lastScroll = scrollY;
		if (moved) direction = Math.sign(moved);
		const speed = Math.min((Math.abs(moved) / frames) * 0.4, 10) + 0.5;
		const width = group.offsetWidth;
		x -= speed * direction * frames;
		if (x <= -width) x += width;
		else if (x > 0) x -= width;
		tickerTrack.style.setProperty('--ticker-x', `${x}px`);
	};
	const start = () => {
		cancelAnimationFrame(request);
		if (lessMotion.matches || !visible) return;
		last = 0;
		lastScroll = scrollY;
		request = requestAnimationFrame(tick);
	};
	let visible = false;
	// One call can carry several changes when the page is busy: the last one is current.
	new IntersectionObserver((entries) => {
		visible = entries.at(-1).isIntersecting;
		start();
	}).observe(tickerTrack);
	lessMotion.addEventListener('change', start);
}

// JS/PHP/Rust/Go switch: show one server language across the page and remember it.
const targetButtons = document.querySelectorAll('[data-target-choice]');
const showTarget = (target) => {
	document.documentElement.dataset.target = target;
	document.dispatchEvent(new CustomEvent('xph:target', { detail: target }));
	for (const button of targetButtons) {
		button.setAttribute('aria-pressed', String(button.dataset.targetChoice === target));
	}
};
const targets = ['js', 'php', 'rust', 'go'];
const initialTarget = targets.includes(document.documentElement.dataset.target)
	? document.documentElement.dataset.target
	: 'js';
showTarget(initialTarget);
for (const button of targetButtons) {
	button.addEventListener('click', () => {
		// Keep the clicked switch in place when content above it changes height.
		const top = button.getBoundingClientRect().top;
		chooseTarget(button.dataset.targetChoice);
		// Follow with the starter, if the open platform has one in this language.
		const starter = starterFor(platform, button.dataset.targetChoice);
		if (starter && starter.dataset.platform !== 'wordpress') showStarter(starter);
		moveBy(button.getBoundingClientRect().top - top);
	});
}
const chooseTarget = (target) => {
	showTarget(target);
	try {
		localStorage.setItem('xph-target', target);
	} catch {}
};

// Starter picker: where it runs, then the language (or kind) of starter. A language that the
// platform offers follows the page's; choosing a starter's language switches the page's.
const platformButtons = document.querySelectorAll('[data-platform-choice]');
const starterButtons = document.querySelectorAll('[data-template-choice]');
let platform = 'server';
const startersOf = (name) =>
	[...starterButtons].filter((button) => button.dataset.platform === name);
const starterFor = (name, target) =>
	startersOf(name).find((button) => button.dataset.lang === target);
const showStarter = (chosen) => {
	platform = chosen.dataset.platform;
	for (const button of platformButtons)
		button.setAttribute('aria-pressed', String(button.dataset.platformChoice === platform));
	for (const button of starterButtons) {
		button.hidden = button.dataset.platform !== platform;
		button.setAttribute('aria-pressed', String(button === chosen));
	}
	for (const panel of document.querySelectorAll('[data-template-panel]'))
		panel.hidden = panel.dataset.templatePanel !== chosen.dataset.templateChoice;
};
showStarter(starterFor('server', initialTarget));
for (const button of platformButtons) {
	button.addEventListener('click', () => {
		// The page's language if this platform has it, else its first starter. That one leaves
		// the page's language alone.
		const name = button.dataset.platformChoice;
		showStarter(starterFor(name, document.documentElement.dataset.target) ?? startersOf(name)[0]);
	});
}
for (const button of starterButtons) {
	button.addEventListener('click', () => {
		showStarter(button);
		if (button.dataset.lang) chooseTarget(button.dataset.lang);
	});
}

// Component anatomy: pointing at a part highlights its lines in the example.
for (const part of document.querySelectorAll('[data-lines]')) {
	const [first, last] = part.dataset.lines.split('-').map(Number);
	const mark = (on) => {
		for (const code of document.querySelectorAll('#component code')) {
			code.classList.toggle('is-marked', on);
			code.querySelectorAll('.line').forEach((line, index) => {
				line.classList.toggle('is-lit', on && index + 1 >= first && index + 1 <= last);
			});
		}
	};
	part.addEventListener('pointerenter', () => mark(true));
	part.addEventListener('pointerleave', () => mark(false));
}

// Syntax reference: mark the sidebar topic whose section is being read.
const syntaxTopics = [...document.querySelectorAll('.syntax-topics a')].map((link) => ({
	link,
	group: document.getElementById(link.hash.slice(1))?.closest('.syntax-group'),
}));
const syntaxLayout = document.querySelector('.syntax-layout');
let syntaxFrame;
const markSyntaxTopic = () => {
	syntaxFrame = 0;
	// The section crossing a line a third of the way down the screen counts as being read.
	const line = innerHeight / 3;
	const layout = syntaxLayout.getBoundingClientRect();
	// Before the reference its first topic stays marked, and after it its last.
	let current = layout.bottom > line ? syntaxTopics[0] : syntaxTopics.at(-1);
	if (layout.top <= line && layout.bottom > line) {
		for (const topic of syntaxTopics) {
			if (topic.group && topic.group.getBoundingClientRect().top <= line) current = topic;
		}
	}
	for (const topic of syntaxTopics) {
		if (topic === current) topic.link.setAttribute('aria-current', 'true');
		else topic.link.removeAttribute('aria-current');
	}
};
if (syntaxLayout && syntaxTopics.length) {
	const queue = () => (syntaxFrame ||= requestAnimationFrame(markSyntaxTopic));
	addEventListener('scroll', queue, { passive: true });
	addEventListener('resize', queue);
	markSyntaxTopic();
}

// Benchmark numbers count up the first time they come into view. Screen readers get the final
// figure; the counting copy is hidden from them.
const counters = new WeakMap();
const prepareCount = (element) => {
	const text = element.textContent;
	const match = text.match(/\d[\d,]*(?:\.\d+)?/);
	if (!match) return;
	const decimals = match[0].split('.')[1]?.length ?? 0;
	const format = new Intl.NumberFormat('en-US', {
		minimumFractionDigits: decimals,
		maximumFractionDigits: decimals,
	});
	const shown = document.createElement('span');
	shown.setAttribute('aria-hidden', 'true');
	const label = document.createElement('span');
	label.className = 'sr-only';
	label.textContent = text;
	element.replaceChildren(label, shown);
	const end = Number(match[0].replaceAll(',', ''));
	const draw = (progress) => {
		shown.textContent = text.replace(match[0], format.format(end * progress));
	};
	draw(0);
	counters.set(element, draw);
};
const runCount = (element) => {
	const draw = counters.get(element);
	if (!draw) return;
	counters.delete(element);
	const start = performance.now();
	const step = (now) => {
		// The first frame can carry a time from before the click.
		const t = Math.min(Math.max(now - start, 0) / 1400, 1);
		draw(1 - (1 - t) ** 4);
		if (t < 1) requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
};
const countIn = (scope) => {
	for (const element of scope.querySelectorAll('strong')) runCount(element);
};
const cloudflareButton = document.querySelector('[data-bench-choice="cloudflare"]');
const benchChart = document.querySelector('.bench');
const shownBench = (bench) => {
	const shown = bench.classList.contains('shows-cloudflare')
		? 'cloudflare'
		: document.documentElement.dataset.target;
	return bench.querySelector(`[data-bench="${shown}"]`) ?? bench;
};
cloudflareButton.addEventListener('click', () => {
	benchChart.classList.add('shows-cloudflare');
	for (const button of cloudflareButton.parentElement.children)
		button.setAttribute('aria-pressed', String(button === cloudflareButton));
	countIn(shownBench(benchChart));
});
// Choosing a language, here or elsewhere on the page, brings its chart back.
document.addEventListener('xph:target', () => {
	benchChart.classList.remove('shows-cloudflare');
	cloudflareButton.setAttribute('aria-pressed', 'false');
});
const countScopes = document.querySelectorAll('.speedups, .bench');
if (!lessMotion.matches && countScopes.length) {
	const inView = new Set();
	for (const scope of countScopes) {
		for (const element of scope.querySelectorAll('strong')) prepareCount(element);
	}
	const countObserver = new IntersectionObserver(
		(entries) => {
			for (const { target, isIntersecting } of entries) {
				if (!isIntersecting) {
					inView.delete(target);
					continue;
				}
				inView.add(target);
				countIn(target.matches('.bench') ? shownBench(target) : target);
			}
		},
		{ rootMargin: '0px 0px -15% 0px' },
	);
	for (const scope of countScopes) countObserver.observe(scope);
	// A language shown for the first time while the chart is on screen counts up then.
	document.addEventListener('xph:target', () => {
		for (const scope of inView) if (scope.matches('.bench')) countIn(shownBench(scope));
	});
}
