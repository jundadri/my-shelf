// Draws the app icon (plum square, open book) as PNGs with no dependencies.
import {deflateSync} from 'node:zlib';import {writeFileSync} from 'node:fs';
const crcT=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
const crc=b=>{let c=~0;for(const x of b)c=crcT[(c^x)&255]^(c>>>8);return (~c)>>>0};
const chunk=(t,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc(td));return Buffer.concat([l,td,c])};
function png(S){
  const px=Buffer.alloc(S*(S*3+1));const P=[0x3b,0x1f,0x3a],O=[0xff,0x7a,0x59],L=[0xff,0xe4,0xda];
  const inR=(x,y,x0,y0,x1,y1,r)=>{if(x<x0||x>x1||y<y0||y>y1)return false;const cx=Math.min(Math.max(x,x0+r),x1-r),cy=Math.min(Math.max(y,y0+r),y1-r);return (x-cx)**2+(y-cy)**2<=r*r};
  for(let y=0;y<S;y++){px[y*(S*3+1)]=0;for(let x=0;x<S;x++){
    const u=x/S,v=y/S;let c=P;
    if(inR(u,v,.22,.26,.48,.76,.03))c=L;           // left page
    if(inR(u,v,.52,.26,.78,.76,.03))c=O;           // right page
    if(inR(u,v,.27,.36,.43,.385,.01)||inR(u,v,.27,.45,.43,.475,.01)||inR(u,v,.27,.54,.40,.565,.01))c=P; // lines
    const i=y*(S*3+1)+1+x*3;px[i]=c[0];px[i+1]=c[1];px[i+2]=c[2];}}
  const h=Buffer.alloc(13);h.writeUInt32BE(S,0);h.writeUInt32BE(S,4);h[8]=8;h[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(px)),chunk('IEND',Buffer.alloc(0))]);
}
for(const s of [180,192,512])writeFileSync(new URL(`../icons/icon-${s}.png`,import.meta.url),png(s));
console.log('icons written');
