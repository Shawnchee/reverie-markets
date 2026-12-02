// The DLMM SDK is CJS with `export { DLMM as default }`; under NodeNext types that default is the
// module namespace. This shim gives the class with correct types at runtime and compile time.
import DLMMModule from "@meteora-ag/dlmm";
type DLMMClass = typeof DLMMModule.default;
const m = DLMMModule as unknown as { default?: DLMMClass } & DLMMClass;
export const DLMM: DLMMClass = (m.default ?? m) as DLMMClass;
export default DLMM;
