import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const assets = [
	['credentials/inboxfound.svg', 'dist/credentials/inboxfound.svg'],
	['credentials/inboxfound.dark.svg', 'dist/credentials/inboxfound.dark.svg'],
	['nodes/InboxFound/inboxfound.svg', 'dist/nodes/InboxFound/inboxfound.svg'],
	['nodes/InboxFound/inboxfound.dark.svg', 'dist/nodes/InboxFound/inboxfound.dark.svg'],
	['nodes/InboxFound/InboxFound.node.json', 'dist/nodes/InboxFound/InboxFound.node.json'],
];

for (const [src, dest] of assets) {
	const srcPath = resolve(src);
	const destPath = resolve(dest);
	mkdirSync(dirname(destPath), { recursive: true });
	copyFileSync(srcPath, destPath);
}
