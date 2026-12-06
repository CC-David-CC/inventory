import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({

  base: './',
  publicDir: false,
  plugins: [{
    name:'inventory-hosted-assets',
    generateBundle() {
      const add = name => this.emitFile({type:'asset',fileName:name,source:readFileSync(join('public',name))});
      for (const name of ['manifest.json','favicon.ico','icon-192.png','icon-512.png','icon-maskable-512.png']) add(name);
      add('stock-posting.mjs');
      add('replenishment.mjs');
      add('farm-harvests.mjs');
      add('production-batches.mjs');
      add('quality-recalls.mjs');
      add('wholesale-orders.mjs');
      add('retail-orders.mjs');
      add('count-approvals.mjs');
      add('branch-transfers.mjs');
      for (const folder of ['legal']) for (const name of readdirSync(join('public',folder))) add(folder+'/'+name);
    },
  }],

  build: { rollupOptions:{input:['index.html','native.html']},target: 'es2022', cssTarget: 'safari15' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
  },
});
