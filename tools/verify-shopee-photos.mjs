/**
 * Rafa — fotos EXATAS de anúncios da Shopee.
 * Executar na máquina com acesso normal à Shopee:
 * npm install --no-save playwright
 * npx playwright install chromium
 * node tools/verify-shopee-photos.mjs
 * Faz download apenas depois de abrir o próprio link enviado pela Rafa;
 * nunca substitui link de compra e nunca usa fotos de produtos similares.
 */
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const htmlPath=path.join(root,'landing','produtos.html');
const assetDir=path.join(root,'landing','assets','products');
const reportPath=path.join(root,'tools','shopee-images-manifest.json');
const original=await readFile(htmlPath,'utf8');
const cards=[...original.matchAll(/<article class="product-card[^]*?<\/article>/g)].map(m=>{
  const block=m[0],link=block.match(/href="(https:\/\/s\.shopee\.com\.br\/[^"]+)"/)?.[1]?.replaceAll('&amp;','&');
  const code=link?.match(/s\.shopee\.com\.br\/([A-Za-z0-9]+)/)?.[1];
  return link&&code?{block,link,code,title:block.match(/<h3>([^]*?)<\/h3>/)?.[1]??'Produto'}:null;
}).filter(Boolean);
if(cards.length!==17)throw new Error('Esperados 17 links; encontrei '+cards.length+'.');
await mkdir(assetDir,{recursive:true});
const ctx=await chromium.launchPersistentContext(path.join(os.homedir(),'.rafa-shopee-browser'),{
  headless:false,viewport:{width:1440,height:900},locale:'pt-BR'
});
let updated=original;
const log=[];
function listing(url){
  try{
    const u=new URL(url);
    return /(^|\.)shopee\.com\.br$/.test(u.hostname)&&(/i\.\d+\.\d+/.test(u.pathname)||/product\/\d+\/\d+/.test(u.pathname));
  }catch{return false;}
}
function extension(b){
  if(b.length<10000)return null;
  if(b[0]===255&&b[1]===216&&b[2]===255)return 'jpg';
  if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';
  if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
  return null;
}
try{
  for(const [idx,c] of cards.entries()){
    const p=await ctx.newPage(),r={n:idx+1,link:c.link,card:c.title,status:'pendente'};
    console.log('Abrindo '+(idx+1)+'/17: '+c.title);
    try{
      await p.goto(c.link,{waitUntil:'domcontentloaded',timeout:35000});
      await p.waitForTimeout(2000);
      if(!listing(p.url())){
        console.log('Resolva captcha/login ou abra o anúncio na janela e pressione Enter.');
        await new Promise(resolve=>process.stdin.once('data',resolve));
      }
      if(!listing(p.url()))throw Error('Link não resolveu para anúncio identificável.');
      const name=(await p.locator('h1').first().textContent({timeout:12000})??'').trim();
      if(name.length<8)throw Error('Anúncio não carregou o título.');
      const images=await p.evaluate(()=>{
        const imgs=[...document.querySelectorAll('img')].map(i=>({
          url:i.currentSrc||i.src,w:i.naturalWidth,h:i.naturalHeight,
          area:i.getBoundingClientRect().width*i.getBoundingClientRect().height,
          y:i.getBoundingClientRect().y
        })).filter(i=>i.w>=250&&i.h>=250&&/img\.susercontent\.com\/file\//.test(i.url));
        imgs.sort((a,b)=>(b.y>=0&&b.y<1000?1:0)-(a.y>=0&&a.y<1000?1:0)||b.area-a.area);
        const meta=document.querySelector('meta[property="og:image"]')?.content;
        return [...new Set([...imgs.map(x=>x.url),meta].filter(Boolean))];
      });
      let picked;
      for(const src of images.slice(0,7)){
        if(!src.startsWith('https://'))continue;
        try{
          const response=await ctx.request.get(src,{timeout:16000,headers:{Referer:'https://shopee.com.br/'}});
          if(!response.ok())continue;
          const bytes=await response.body(),ext=extension(bytes);
          if(!ext)continue;
          const filename='shopee-'+c.code+'.'+ext;
          await writeFile(path.join(assetDir,filename),bytes);
          picked={filename,src};break;
        }catch{}
      }
      if(!picked)throw Error('Não foi possível baixar foto desta página específica.');
      const replacement=c.block.replace(/(<div class="product-mark" aria-hidden="true">)(?:<img class="product-thumb"[^>]*>)?/,
        '$1<img class="product-thumb" src="/assets/products/'+picked.filename+'" alt="" loading="lazy" decoding="async">');
      if(replacement===c.block)throw Error('Card não pôde receber a imagem.');
      updated=updated.replace(c.block,replacement);
      Object.assign(r,{status:'capturada_do_link_original',anuncio:p.url(),tituloAnuncio:name,
        imagemOriginal:picked.src,arquivo:'landing/assets/products/'+picked.filename});
      console.log('Imagem do próprio anúncio: '+picked.filename);
    }catch(e){r.erro=String(e.message||e);console.log('SEM FOTO: '+r.erro);}
    finally{log.push(r);await p.close();}
  }
}finally{await ctx.close();}
await writeFile(htmlPath,updated,'utf8');
await writeFile(reportPath,JSON.stringify({obtidas:log.filter(x=>x.status==='capturada_do_link_original').length,lista:log},null,2));
console.log('Concluído. Verifique as fotos e o relatório antes de publicar. Links de compra preservados.');
