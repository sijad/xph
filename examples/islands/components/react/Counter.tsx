import { useState } from 'react';
import styles from './counter.module.css';

export default function Counter({ count }: { count: number }) {
	const [n, set] = useState(count);
	return (
		<button className={`${styles.counter} rounded-md border px-3 py-1`} onClick={() => set(n + 1)}>
			React {n}
		</button>
	);
}

/** A named export of the same file. */
export function Doubled({ count }: { count: number }) {
	return <output>{count * 2}</output>;
}
