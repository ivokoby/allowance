// Import this before anything else. Workers refuse to compile WebAssembly from
// bytes at run time, and the Cardano libraries do exactly that when they load.
// This hands them the same module, precompiled and uploaded with the worker
// (see scripts/extract-wasm.mjs), whenever they ask to compile bytes we know.
import { MODULES } from "./wasm.generated";

function known(source: BufferSource): WebAssembly.Module {
  const module = MODULES[String(source.byteLength)];
  if (!module) throw new Error(`A WebAssembly module of ${source.byteLength} bytes is not in the upload: run scripts/extract-wasm.mjs`);
  return module;
}

const wasm = WebAssembly as unknown as Record<string, unknown>;
const NativeModule = WebAssembly.Module;
const instantiate = WebAssembly.instantiate.bind(WebAssembly) as (source: unknown, imports?: WebAssembly.Imports) => Promise<unknown>;

wasm.instantiate = async (source: BufferSource | WebAssembly.Module, imports?: WebAssembly.Imports) => {
  if (source instanceof NativeModule) return instantiate(source, imports);
  const module = known(source);
  return { module, instance: (await instantiate(module, imports)) as WebAssembly.Instance };
};
wasm.compile = async (source: BufferSource) => known(source);
wasm.Module = new Proxy(NativeModule, { construct: (_target, [source]: [BufferSource]) => known(source) });
