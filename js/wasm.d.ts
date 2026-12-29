import Fuse from './index'

/** Initialize the WebAssembly Rust engine before constructing `Fuse`. Safe to call multiple times. */
export declare function init(
  moduleOrPath?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
): Promise<void>

export declare class QuickFuseIndex {
  size(): number
  toJSON(): Fuse.SerializedIndex
  serialize(): Fuse.SerializedIndex
}

export { Fuse }
export default Fuse
