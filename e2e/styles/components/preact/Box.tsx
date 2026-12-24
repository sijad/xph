import { useState } from 'preact/hooks';
import card from '../card.module.scss';
import styles from '../two.module.css';

export default function Box() {
	const [n, set] = useState(0);
	return (
		<button className={`${card.card} ${styles.two}`} onClick={() => set(n + 1)}>
			{n}
		</button>
	);
}
