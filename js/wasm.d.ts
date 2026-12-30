import Fuse from './index'

export interface WasmInitOutput {
  readonly memory: WebAssembly.Memory
}

/** Initialize the WebAssembly Rust engine before constructing `Fuse`. Safe to call multiple times. */
export declare function init(
  moduleOrPath?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
): Promise<WasmInitOutput>

export declare class QuickFuseIndex {
  size(): number
  toJSON(): Fuse.SerializedIndex
  serialize(): Fuse.SerializedIndex
}

export { Fuse }
export default Fuse
