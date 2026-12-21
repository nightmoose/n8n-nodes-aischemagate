const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

const assets = [
	['nodes/AiSchemaGate/aischemagate.svg', 'dist/nodes/AiSchemaGate/aischemagate.svg'],
	['nodes/AiSchemaGate/aischemagate.dark.svg', 'dist/nodes/AiSchemaGate/aischemagate.dark.svg'],
	['credentials/aischemagate.svg', 'dist/credentials/aischemagate.svg'],
	['credentials/aischemagate.dark.svg', 'dist/credentials/aischemagate.dark.svg'],
];

for (const [src, dest] of assets) {
	const srcPath = path.join(root, src);
	const destPath = path.join(root, dest);
	fs.mkdirSync(path.dirname(destPath), { recursive: true });
	fs.copyFileSync(srcPath, destPath);
}
