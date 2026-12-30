// Listas fijas para el Taller: el operador elige, no escribe. Si una pieza ya trae un valor fuera de la lista (datos viejos), el selector lo conserva.
export const screenInchOptions = [11.5, 14, 15.6, 17] as const;
// «external»: torres y equipos de escritorio, cuya pantalla es un monitor aparte.
export const screenTypeOptions = [{ value: "standard", label: "LED" }, { value: "slim", label: "LED Slim" }, { value: "small", label: "Small" }, { value: "external", label: "Externa (torre o escritorio)" }] as const;
export const screenTypeLabel = (v: string) => (v === "special" ? "Especial" : screenTypeOptions.find(o => o.value === v)?.label ?? "Sin comprobar");

export const ramCapacityOptions = [2, 4, 8, 16, 32, 64] as const;
export const ramGenerationOptions = ["DDR2", "DDR3", "DDR3L", "DDR4", "DDR5"] as const;
export const ramFormatOptions = ["SO-DIMM", "DIMM"] as const;

export const storageCapacityOptions = [32, 64, 120, 128, 240, 256, 320, 480, 500, 512, 960, 1000, 2000] as const;
export const storageTechnologyOptions = ["HDD", "SSD"] as const;
export const storageInterfaceOptions = ["SATA", "NVMe", "IDE", "SAS"] as const;
export const storageFormatOptions = ["2.5\"", "3.5\"", "M.2", "mSATA"] as const;

export const chargerVoltageOptions = [5, 12, 15, 18.5, 19, 19.5, 20] as const;
export const chargerCurrentOptions = [2, 2.31, 3.25, 3.42, 4.62, 6.15] as const;
export const chargerWattsOptions = [30, 45, 65, 90, 120, 135] as const;

export const capacityLabel = (gb: number) => (gb >= 1000 ? `${gb / 1000} TB` : `${gb} GB`);

// Velocidades JEDEC habituales (MT/s); la RAM puede quedar sin velocidad si no se ve en la etiqueta.
export const ramSpeedOptions = [800, 1066, 1333, 1600, 1866, 2133, 2400, 2666, 2933, 3200, 4800, 5200, 5600] as const;
// Estado físico al recibir (2026-12-30): solo Nuevo, Bueno, Regular o Malo. «Perfecto» y «Pendiente» de equipos viejos se muestran igual.
export const physicalOptions = [{ value: "new", label: "Nuevo" }, { value: "good", label: "Bueno" }, { value: "fair", label: "Regular" }, { value: "bad", label: "Malo" }] as const;
export const physicalLabel = (v: string) => (v === "perfect" ? "Bueno" : v === "unknown" ? "Sin revisar" : physicalOptions.find(o => o.value === v)?.label ?? v);
export const deviceTypeOptions = [{ value: "laptop", label: "Portátil" }, { value: "desktop", label: "Torre / escritorio" }] as const;
export const deviceTypeLabel = (v?: string | null) => deviceTypeOptions.find(o => o.value === v)?.label ?? "Sin definir";
// Disco soldado o integrado es lo mismo para el taller: una sola opción, siempre SSD y solo se pide la capacidad.
export const storageInstallationOptions = [{ value: "removable", label: "Extraíble" }, { value: "integrated", label: "Soldado / integrado" }, { value: "unknown", label: "Sin identificar" }] as const;
export const installationOptions = [{ value: "removable", label: "Extraíble" }, { value: "soldered", label: "Soldada" }, { value: "integrated", label: "Integrada" }, { value: "unknown", label: "Sin identificar" }] as const;
export const partConditionOptions = [{ value: "untested", label: "Pendiente de probar" }, { value: "functional", label: "Funciona" }, { value: "defective", label: "Presenta falla" }] as const;
// Trabajos que se suelen anotar al recibir; se puede escribir cualquier otro.
export const pendingWorkPresets = ["Instalar batería", "Instalar RAM", "Instalar disco", "Cambiar pantalla", "Cambiar teclado", "Revisar bisagras", "Colocar skin", "Limpieza interna"] as const;
