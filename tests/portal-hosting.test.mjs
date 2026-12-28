// Offline release checks. Run with Node 24, no npm install or network needed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";

const portal = new URL("../portal/", import.meta.url);
const read = name => readFileSync(new URL(name,portal),"utf8");
const html = read("index.html");
const manifest = JSON.parse(read("vendor/integrity.json"));
const library = folder => Object.keys(manifest).find(name => name.startsWith(folder+"-"));
const viewer = library("pdfjs"), auth = library("supabase"), uploads = library("tus");
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)];

test("portal scripts, styles, workers and decoders resolve without hosted libraries", () => {
  const cssAndJs = readdirSync(portal).filter(name=>/\.(?:css|js)$/.test(name));
  for (const name of ["index.html", ...cssAndJs]) {
    const source = read(name);
    assert.doesNotMatch(source,/\b(?:esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)\b/i,name);
    assert.doesNotMatch(source,/(?:\bimport\s*\(\s*|\bfrom\s+|\b(?:script|link)\b[^>]{0,150}\b(?:src|href)=|url\(\s*)["']?(?:https?:)?\/\//i,name);
  }
  for (const [tag,source] of scripts) {
    assert.equal(new URL(source, portal).protocol,"file:");
    assert.ok(read(source.split("?")[0]).length);
    if (tag.includes("vendor/")) {
      assert.match(tag,/\bdefer\b/);
      const [folder,name] = source.split("vendor/")[1].split("/");
      assert.ok(tag.includes('integrity="'+manifest[folder].files[name]+'"'));
    }
  }
  assert.equal(scripts.filter(([,s])=>s.includes("vendor/")).length,2);
  assert.ok(scripts[0][1].includes(auth)&&scripts[1][1].includes(uploads));
  assert.match(scripts.at(-1)[1],/app\.js/);
  assert.doesNotMatch(html,/pdf\.worker|pdfjs-|pdf\.min/);
  const reader=read("pdf-reader.js");
  assert.ok(reader.includes('new URL("./vendor/'+viewer+'/", import.meta.url)'));
  for (const file of ["pdf.min.mjs","pdf.worker.min.mjs","cmaps/","iccs/","wasm/","standard_fonts/"]) {
    assert.ok(reader.includes('assets + "'+file+'"'));
    assert.ok(Object.keys(manifest[viewer].files).some(n=>n.startsWith(file)));
  }
});

test("pinned vendor files and their license notices match the release inventory", () => {
  for (const [dir,meta] of Object.entries(manifest)) {
    assert.match(meta.source,/^https:\/\/registry\.npmjs\.org\//);
    assert.ok(dir.endsWith("-"+meta.version));
    assert.ok(meta.files.LICENSE);
    for(const [file,hash] of Object.entries(meta.files)){
      const bytes=readFileSync(new URL("vendor/"+dir+"/"+file,portal));
      assert.equal("sha384-"+createHash("sha384").update(bytes).digest("base64"),hash,dir+"/"+file);
    }
  }
});

test("the shipped browser bundles expose both APIs and route sign-in only to the configured server", async () => {
  const calls=[];
  const env={
    URL,URLSearchParams,Headers,Response,Request,AbortController,TextEncoder,TextDecoder,
    Blob,File,FormData,WebSocket,atob,btoa,setTimeout,clearTimeout,setInterval,clearInterval,
    crypto,structuredClone,console,XMLHttpRequest:class{},
    fetch:async(url,opts)=>{
      calls.push([String(url),opts.method]);
      return Response.json({message:"Invalid login credentials",code:"invalid_credentials"},{status:400});
    },
  };
  env.self=env.window=env;
  for(const [,src] of scripts.filter(([,src])=>src.includes("vendor/"))) {
    runInNewContext(read(src),env,{filename:src,timeout:4000});
  }
  assert.equal(typeof env.tus.Upload,"function");
  assert.equal(env.tus.isSupported,true);
  assert.equal(typeof env.supabase.createClient,"function");
  const client=env.supabase.createClient("https://portal.invalid","test-only",{
    auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}
  });
  const result=await client.auth.signInWithPassword({email:"test@example.invalid",password:"synthetic-fixture"});
  assert.equal(result.error?.status,400);
  assert.deepEqual(calls,[["https://portal.invalid/auth/v1/token?grant_type=password","POST"]]);
});
