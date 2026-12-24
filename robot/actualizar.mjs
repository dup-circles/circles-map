// Robot del mapa de círculos DUP
// 1) Lee todos los círculos de Airtable
// 2) Calcula coordenadas faltantes (Nominatim / OpenStreetMap) y las guarda en Airtable
// 3) Descarga las fotos de los círculos publicados
// 4) Escribe sitio/data/circulos.json para la página
//
// Solo escribe en Airtable los campos Latitude, Longitude y "Estado mapa".

import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { parsePhoneNumberFromString, getCountryCallingCode } from "libphonenumber-js/max";   // lo instala el workflow

const TOKEN = process.env.AIRTABLE_TOKEN;
if (!TOKEN) { console.error("Falta el secreto AIRTABLE_TOKEN"); process.exit(1); }

const BASE = "appSias45AaIRiFWA";
const TABLE = "tblXjtZI857HIqarB";
const F = {
  nombre: "fld7jaJ1WUIMxBJsn", pais: "fldhHXURpXbNZ6c29",
  ciudad: "fldUykq6i4GoXeFao", venue: "fldev2BGQTJGrSnHP", calle: "fldt4ijqNaIdDhnBa",
  cp: "fldr1blVgWKDirB1u", nombrePila: "fldhYkfdsW7Rjk1yk", apellido: "fldefHPlN5ADQwdrI",
  tel: "fldjasftvLh7VbD8Y", email: "fldYpkAFaKUsuLolJ", frecuencia: "fldgg4vQNNs4oCFMQ",
  comentarios: "fldtMpMezNjpJXBD5", web: "fldunr9AuPPO9FVV6",
  modificado: "fldhjjNPI1QdWoRza", foto: "fldFHNtdJyBcuGCno", lat: "fldmtlBCkoXSVTR3M",
  lng: "fldw2oxwHsjLzuTkU", id: "fldBLjQIZ12zpUnH6", publicar: "fldnnKsIDR9RLnomK",
  whatsapp: "fldczmUxm2Zykp6UE",   // "WhatsApp": Sí / No / vacío
  estado: "flddtHpMGKsW91l48"   // "State/Province" (campo normal, no el de IA)
};
const ESTADO_CAMPO = "Estado mapa";
const ESTADO_ID = "flddkFIbasxUUPuE0";
const UA = "DUP-mapa-circulos/1.0 (https://github.com/dup-circles/circles-map)";
const OUT = "sitio";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const txt = v => {
  if (v == null) return "";
  if (typeof v === "object" && "value" in v) v = v.value;   // campos de IA
  if (Array.isArray(v)) v = v.join(", ");
  v = String(v).trim();
  return /^(none|unknown|n\/a|-)$/i.test(v) ? "" : v;
};
const num = v => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
// Link de la web: acepta "https://…", "www.…" o "dominio.org/…" (sin el campo de IA "website fixed").
// Los dominios sin "https://" solo valen con terminaciones conocidas, para no convertir "St.Louis" o "Ithaca.NY" en links.
const TLD = new Set("com org net edu gov info io co me app art life community center church online site world earth love dance de uk fr es it nl be ch at au nz ca us ar mx br cl uy pe co ie se dk no fi pl cz pt gr hu ro ru jp in za il tr eu".split(" "));
const urlDe = v => {
  const t = txt(v).replace(/\\/g, "");   // Airtable guarda "_" como "\\_" en el texto con formato: sin esto el link queda roto
  const m = t.match(/https?:\/\/[^\s<>"\]]+/);
  if (m) return m[0].replace(/[.,;)]+$/, "");   // saca el ")" final de links con formato [texto](link)
  const sinMails = t.replace(/\S+@\S+/g, " ");
  for (const d of sinMails.matchAll(/\b(?:www\.)?[a-z0-9-]{2,}(?:\.[a-z0-9-]+)*\.([a-z]{2,})(?:\/[^\s<>"]*)?/g))
    if (TLD.has(d[1]) || d[0].startsWith("www.")) return "https://" + d[0].replace(/[.,;)]+$/, "");
  return "";
};

// Código de país (ISO de 2 letras) a partir del nombre escrito, sin el campo de IA "country ab".
// Usa los nombres de países que trae Node en varios idiomas, más algunos alias comunes.
const sinTildes = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\b(and|the)\b/g, " ").replace(/\s+/g, " ").trim();
const CODIGOS = new Map();
{
  const letras = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const NO_ISO = new Set("AC AN BU CP CQ CS DD DG DY EA EU EZ FX HV IC NH NT QO RH SU TA TP UK UN VD XA XB YD YU ZR ZZ".split(" "));
  const idiomas = ["en", "es", "fr", "de", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "hu", "tr", "ro"].map(l => new Intl.DisplayNames([l], { type: "region" }));
  for (const a of letras) for (const b of letras) {
    const c = a + b;
    if (NO_ISO.has(c)) continue;   // códigos reservados o viejos (UK, FX, EU…): Nominatim no los usa
    for (const dn of idiomas) {
      let n; try { n = dn.of(c); } catch { continue; }
      if (n && n !== c) CODIGOS.set(sinTildes(n), c);
    }
  }
  const alias = { "usa": "US", "us": "US", "u s a": "US", "united states of america": "US", "america": "US",
    "uk": "GB", "u k": "GB", "england": "GB", "scotland": "GB", "wales": "GB", "northern ireland": "GB", "great britain": "GB",
    "holland": "NL", "deutschland": "DE", "turkey": "TR", "czech republic": "CZ", "russia": "RU", "south korea": "KR", "korea": "KR",
    "russian federation": "RU", "hong kong": "HK", "macau": "MO", "macao": "MO", "macedonia": "MK", "ivory coast": "CI", "palestine": "PS",
    "aotearoa": "NZ", "burma": "MM", "swaziland": "SZ", "cape verde": "CV", "east timor": "TL", "vatican": "VA",
    "congo democratic republic of": "CD", "democratic republic of congo": "CD" };
  for (const [k, v] of Object.entries(alias)) CODIGOS.set(k, v);
}
// Acepta también la forma "Korea, Republic of" / "Iran, Islamic Republic of" (usa lo que va antes de la coma)
const codigoPais = p => { const t = txt(p); return CODIGOS.get(sinTildes(t)) || CODIGOS.get(sinTildes(t.split(",")[0])) || ""; };

// Teléfono a formato internacional (+código de país), usando el país del círculo.
// Acepta lo que deja el formulario: "(56) (9) 68039049", "(0031) (6) 18887523", "1-503-245-7339", "(331) 411-7292"…
// Devuelve null si no es un número posible: el mapa entonces no muestra botones de teléfono (antes salían rotos).
// whatsapp = false si es seguro un fijo, y también en los números +1 (EE. UU./Canadá), donde no se distingue un fijo de un celular.
// El campo "WhatsApp" de Airtable manda sobre esto: ver botonWhatsapp.
function telefonoInternacional(texto, iso) {
  const t = txt(texto).replace(/[​-‏‪-‮⁦-⁩]/g, "").trim();
  if (!/\d/.test(t)) return null;
  let cc = "";
  try { cc = iso ? getCountryCallingCode(iso) : ""; } catch { iso = ""; }
  const grupos = [...t.matchAll(/\(([^)]*)\)/g)].map(m => m[1].replace(/\D/g, ""));
  const resto = t.replace(/\([^)]*\)/g, " ").replace(/\D/g, "");
  const cand = [];
  if (grupos.length >= 2) {   // formato del formulario: (código de país) (área) número
    const a = grupos[0].replace(/^0+/, "");
    if (a && (a === cc || /^\s*\(?\+/.test(t))) cand.push("+" + a + grupos.slice(1).join("").replace(/^0+/, "") + resto);
    cand.push(grupos.join("") + resto);                         // o el primer paréntesis era el área (falta el país)
  }
  if (/^\s*(\+|00)/.test(t)) cand.push("+" + t.replace(/^\s*(\+|00)/, "").replace(/\D/g, ""));
  cand.push(t.replace(/\D/g, ""));
  if (grupos.length >= 2) {
    const a = grupos[0].replace(/^0+/, "");
    if (a === cc || /^\s*\(?\+/.test(t)) cand.push("+" + a + resto.replace(/^0+/, ""));            // sobra el paréntesis del medio
    if (a && a !== cc) cand.push("+" + a + grupos.slice(1).join("").replace(/^0+/, "") + resto);   // número de otro país
  }
  for (const c of cand) {
    let p = null;
    try { p = c.startsWith("+") ? parsePhoneNumberFromString(c) : parsePhoneNumberFromString(c, iso || undefined); } catch { p = null; }
    if (p && p.isValid()) {
      const tipo = p.getType();
      return { numero: p.number, whatsapp: p.countryCallingCode !== "1" && !["FIXED_LINE", "TOLL_FREE", "PREMIUM_RATE", "SHARED_COST"].includes(tipo) };
    }
  }
  return null;
}

// Botón de WhatsApp: "Sí" lo muestra, "No" lo oculta; vacío = lo que decide telefonoInternacional.
function botonWhatsapp(campo, tel) {
  if (!tel) return false;
  const v = sinTildes(txt(campo));
  return v === "si" ? true : v === "no" ? false : tel.whatsapp;
}

async function airtable(path, opts = {}) {
  for (let intento = 0; intento < 5; intento++) {
    const r = await fetch(`https://api.airtable.com/v0/${BASE}/${TABLE}${path}`, {
      ...opts, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...(opts.headers || {}) }
    });
    if (r.status === 429) { await sleep(30000); continue; }
    if (!r.ok) throw new Error(`Airtable ${r.status}: ${await r.text()}`);
    await sleep(250); // máximo 5 pedidos por segundo
    return r.json();
  }
  throw new Error("Airtable: demasiados pedidos seguidos");
}

async function leerTodo() {
  const out = []; let offset = "";
  do {
    const q = `?pageSize=100&returnFieldsByFieldId=true${offset ? `&offset=${offset}` : ""}`;
    const res = await airtable(q);
    out.push(...res.records); offset = res.offset || "";
  } while (offset);
  return out;
}

const cache = new Map();
// soloCiudad: devuelve solo ciudades/pueblos/aldeas, no condados ni provincias (featureType=city de Nominatim)
async function geocodificar(q, pais = "", soloCiudad = false) {
  const clave = `${q}|${pais}|${soloCiudad}`;
  if (cache.has(clave)) return cache.get(clave);
  let u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&accept-language=en&q=${encodeURIComponent(q)}`;
  if (pais) u += `&countrycodes=${pais.toLowerCase()}`;
  if (soloCiudad) u += `&featureType=city`;
  let res = null;
  try {
    const r = await fetch(u, { headers: { "User-Agent": UA } });
    if (r.ok) {
      const j = await r.json();
      // numero: el resultado trae número de casa; categoria: tipo de lugar (highway = una calle, amenity = un centro, etc.)
      if (j[0]) res = { lat: +j[0].lat, lng: +j[0].lon, numero: !!(j[0].address && j[0].address.house_number), categoria: j[0].category || "" };
    }
  } catch (e) { res = null; }
  await sleep(1100); // política de Nominatim: 1 pedido por segundo
  cache.set(clave, res);
  return res;
}

// Ubicación de un código postal (búsqueda estructurada: el código manda, no se mezcla con nombres)
const cacheCP = new Map();
async function geocodificarCP(cp, pais = "") {
  if (!cp || !pais) return null;
  if (pais === "US") { const m = cp.match(/\b\d{5}\b/); if (!m) return null; cp = m[0]; }   // "97403-1536" → "97403"
  const clave = `${cp}|${pais}`;
  if (cacheCP.has(clave)) return cacheCP.get(clave);
  let res = null;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&postalcode=${encodeURIComponent(cp)}&countrycodes=${pais.toLowerCase()}`, { headers: { "User-Agent": UA } });
    if (r.ok) { const j = await r.json(); if (j[0]) res = { lat: +j[0].lat, lng: +j[0].lon }; }
  } catch (e) { res = null; }
  await sleep(1100);
  cacheCP.set(clave, res);
  return res;
}

const cacheP = new Map();
async function photon(q, pais = "") {
  const clave = `${q}|${pais}`;
  if (cacheP.has(clave)) return cacheP.get(clave);
  let res = null;
  try {
    const r = await fetch(`https://photon.komoot.io/api/?limit=5&q=${encodeURIComponent(q)}`, { headers: { "User-Agent": UA } });
    if (r.ok) {
      const j = await r.json();
      const ok = (j.features || []).find(ft => {
        const p = ft.properties || {};
        if (pais && (p.countrycode || "").toUpperCase() !== pais) return false;
        return p.type === "house" || p.type === "street" || !["place", "boundary"].includes(p.osm_key);
      });
      if (ok) res = { lat: ok.geometry.coordinates[1], lng: ok.geometry.coordinates[0],
        numero: !!ok.properties.housenumber, categoria: ok.properties.osm_key || "" };
    }
  } catch (e) { res = null; }
  await sleep(1100);
  cacheP.set(clave, res);
  return res;
}

// Limpieza de datos cargados a mano
const limpiarCiudad = c => {
  c = txt(c).replace(/\([^)]*\)/g, " ");
  if (c.includes(" - ")) c = c.split(" - ").pop();
  return c.replace(/\b(area|region|zone)\b/ig, " ").replace(/\s+/g, " ").trim();
};
// Frases que la gente escribe en "Street Address" en vez de una calle (palabras completas: "Zandzoom" sí es una calle)
const NO_ES_CALLE = /\b(to be determined|tbd|tba|unknown|none|call for|varies|variable|various|rotating|online|zoom|e-?mail|contact|on request|upon request|ask for|pm for|dm for|message|please|p\.?\s?o\.?\s?box)\b/i;
const limpiarCalle = c => {
  const lineas = txt(c).split(/\r?\n/).map(l => l.replace(/\([^)]*\)/g, " ").trim())
    .filter(l => l && !NO_ES_CALLE.test(l));
  return (lineas[0] || "").replace(/\s+/g, " ").trim();
};
const limpiarPais = p => /^(other|otro|none|unknown)$/i.test(txt(p)) ? "" : txt(p);

// Punto de referencia de la ciudad (con código postal si hay) para descartar resultados en otra ciudad
const MAX_KM = 30;
const distKm = (a, b) => {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
// Con estado/provincia se busca "ciudad, estado, país": resuelve ciudades con nombre repetido (Chatham, Louisville…)
async function referencia(f) {
  const ciudad = limpiarCiudad(f[F.ciudad]), pais = limpiarPais(f[F.pais]), cp = txt(f[F.cp]), est = txt(f[F.estado]);
  const cod = codigoPais(f[F.pais]);
  if (!ciudad) return null;
  const intentos = [];
  if (est) intentos.push([ciudad, est, pais]);
  if (cp) intentos.push([ciudad, cp, pais]);
  intentos.push([ciudad, pais]);
  // Primero solo ciudades (evita que "Franklin, North Carolina" devuelva el condado); si no hay, como antes
  for (const solo of [true, false])
    for (const v of intentos) { const p = await geocodificar(v.filter(Boolean).join(", "), cod, solo); if (p) return p; }
  return null;
}
const cerca = (p, ref) => !ref || distKm(p, ref) <= MAX_KM;

async function buscarExacta(f) {
  const calle = limpiarCalle(f[F.calle]), ciudad = limpiarCiudad(f[F.ciudad]), venue = txt(f[F.venue]).split(/\r?\n/)[0];
  const pais = limpiarPais(f[F.pais]), cp = txt(f[F.cp]), est = txt(f[F.estado]);
  const cod = codigoPais(f[F.pais]);
  const variantes = [];
  if (calle && ciudad) {
    if (est) variantes.push([calle, ciudad, est, cp, pais], [calle, ciudad, est, pais]);
    variantes.push([calle, ciudad, cp, pais], [calle, ciudad, pais]);
  }
  if (calle && cp) variantes.push([calle, cp, pais]);
  // El nombre del lugar solo ayuda si además hay calle: sin calle, lo que encuentra no es confiable (pasó con Santa Barbara)
  const qVenue = calle && venue && ciudad && !/^(none|unknown|variable)/i.test(venue) ? [venue, ciudad, est, pais].filter(Boolean).join(", ") : "";
  if (qVenue) variantes.push([venue, ciudad, est, pais]);
  const consultas = [...new Set(variantes.map(v => v.filter(Boolean).join(", ")))];
  if (!consultas.length) return null;
  const ref = await referencia(f);
  // Si la calle tiene número, solo es exacto un resultado con número de casa, o el lugar buscado por su nombre.
  // Sin esto, el buscador puede devolver la calle o algo con un nombre parecido y el pin queda mal sin aviso (pasó con Ann Arbor).
  const conNumero = /\d/.test(calle);
  const precisa = (p, q) => !conNumero || p.numero || (q === qVenue && CAT_LUGAR.has(p.categoria));
  let enLaCalle = null;   // primer resultado cercano pero sin el número: se usa si no aparece nada mejor
  for (const buscar of [geocodificar, photon])   // Nominatim primero; Photon como segundo buscador
    for (const q of consultas) {
      const p = await buscar(q, cod);
      if (!p || !cerca(p, ref)) continue;
      if (precisa(p, q)) return p;
      if (!enLaCalle) enLaCalle = { ...p, enLaCalle: true };
    }
  return enLaCalle;
}
// Tipos de lugar que cuentan como "el lugar exacto" cuando se lo encuentra por su nombre (centro, iglesia, edificio…)
const CAT_LUGAR = new Set(["amenity", "building", "leisure", "tourism", "office", "shop", "club", "craft", "historic", "healthcare"]);
async function buscarAproximada(f) {
  const ciudad = limpiarCiudad(f[F.ciudad]), cp = txt(f[F.cp]), pais = limpiarPais(f[F.pais]), est = txt(f[F.estado]);
  const cod = codigoPais(f[F.pais]);
  const intentos = est ? [[ciudad, est, pais], [ciudad, cp, pais], [ciudad, pais]] : [[ciudad, cp, pais], [ciudad, pais]];
  for (const solo of [true, false])   // primero solo ciudades; si no hay, como antes
    for (const v of intentos) {
      if (!v[0]) continue;
      const p = await geocodificar(v.filter(Boolean).join(", "), cod, solo);
      if (p) return p;
    }
  return null;
}

// Control cruzado: si el código postal queda lejos del pin, uno de los dos datos está mal cargado.
// No mueve el pin: deja el aviso en "Estado mapa" para revisarlo.
async function avisoCP(f, punto) {
  const cp = txt(f[F.cp]);
  if (!cp || !punto) return "";
  const z = await geocodificarCP(cp, codigoPais(f[F.pais]));
  if (!z) return "";
  const d = distKm(punto, z);
  return d > MAX_KM ? `Revisar: el código postal ${cp} queda a ${Math.round(d)} km del pin (ciudad, estado o código postal mal cargados)` : "";
}

const records = await leerTodo();
console.log(`Círculos en Airtable: ${records.length}`);

// --- Coordenadas ---------------------------------------------------------------
const APROX_VIEJO = "Ubicación aproximada (centro de la ciudad): revisar dirección";
const APROX_ANTERIOR = "Ubicación aproximada (centro de la ciudad). Si corregís la dirección, borrá Latitude y Longitude para que el robot vuelva a buscar";
const APROX = "Ubicación aproximada (centro de la ciudad): no se encontró la dirección exacta. Si la corregís, borrá Latitude y Longitude para que el robot vuelva a buscar";
const NO_ENCONTRADA = "Dirección no encontrada: corregirla o cargar Latitude y Longitude a mano";
const EN_CALLE = "Ubicación aproximada (sobre la calle, sin el número exacto): revisar el pin. Si está mal, cargá Latitude y Longitude a mano y vaciá este campo";
const cambios = [];
let ubicados = 0, mejorados = 0, aproximados = 0, sinUbicar = 0, avisos = 0, enCalle = 0;
for (const rec of records) {
  const f = rec.fields;
  const tiene = num(f[F.lat]) !== null && num(f[F.lng]) !== null;
  const estado = txt(f[ESTADO_ID]);
  if (tiene && estado !== APROX_VIEJO && estado !== APROX_ANTERIOR) continue;   // ya ubicado, o aproximado ya revisado
  const exacta = await buscarExacta(f);
  if (exacta) {
    if (exacta.enLaCalle) enCalle++; else tiene ? mejorados++ : ubicados++;
    const aviso = await avisoCP(f, exacta);
    if (aviso) avisos++;
    const estadoNuevo = exacta.enLaCalle ? (aviso ? `${EN_CALLE} — ${aviso}` : EN_CALLE) : aviso;
    cambios.push({ id: rec.id, fields: { [F.lat]: exacta.lat.toFixed(6), [F.lng]: exacta.lng.toFixed(6), [ESTADO_CAMPO]: estadoNuevo } });
    f[F.lat] = exacta.lat.toFixed(6); f[F.lng] = exacta.lng.toFixed(6);
    continue;
  }
  if (tiene) { cambios.push({ id: rec.id, fields: { [ESTADO_CAMPO]: APROX } }); aproximados++; continue; }
  const aprox = await buscarAproximada(f);
  if (aprox) {
    aproximados++;
    const aviso = await avisoCP(f, aprox);
    if (aviso) avisos++;
    cambios.push({ id: rec.id, fields: { [F.lat]: aprox.lat.toFixed(6), [F.lng]: aprox.lng.toFixed(6), [ESTADO_CAMPO]: aviso ? `${APROX} — ${aviso}` : APROX } });
    f[F.lat] = aprox.lat.toFixed(6); f[F.lng] = aprox.lng.toFixed(6);
  } else {
    sinUbicar++;
    if (estado !== NO_ENCONTRADA) cambios.push({ id: rec.id, fields: { [ESTADO_CAMPO]: NO_ENCONTRADA } });
  }
}
// --- Revisión opcional: pines a más de 30 km de su ciudad (se activa desde el botón Run workflow) ---
let lejos = 0, enCalleViejos = 0;
if (process.env.REVISAR === "1") {
  const tocados = new Set(cambios.map(c => c.id));
  for (const rec of records) {
    const f = rec.fields;
    if (tocados.has(rec.id) || txt(f[ESTADO_ID])) continue;   // solo los que no tienen aviso
    const lat = num(f[F.lat]), lng = num(f[F.lng]);
    if (lat === null || lng === null) continue;
    const ref = await referencia(f);
    if (!ref) continue;
    const dCiudad = distKm({ lat, lng }, ref);
    if (dCiudad <= MAX_KM) {
      // Cerca de la ciudad. Falta ver si el pin quedó sobre la calle y no en el número (error anterior a este control).
      // Solo se marca si el pin coincide con ese resultado sin número: un pin corregido a mano queda en otro lado y no se toca.
      if (!/\d/.test(limpiarCalle(f[F.calle]))) continue;
      const p = await buscarExacta(f);
      if (p && p.enLaCalle && distKm({ lat, lng }, p) < 0.2) {
        enCalleViejos++;
        cambios.push({ id: rec.id, fields: { [ESTADO_CAMPO]: EN_CALLE } });
      }
      continue;
    }
    // Lejos de la ciudad: se compara también con el código postal. Si está cerca de uno de los dos, no hay alarma
    // (la ciudad puede tener nombre repetido o estar mal cargada, como Mystic o Gifu)
    const cp = txt(f[F.cp]);
    const zCP = await geocodificarCP(cp, codigoPais(f[F.pais]));
    const dCP = zCP ? distKm({ lat, lng }, zCP) : null;
    if (dCP !== null && dCP <= MAX_KM) continue;             // cerca del código postal: OK
    lejos++;
    const detalle = dCP !== null ? `, a ${Math.round(dCP)} km del código postal ${cp}` : " (sin código postal para comparar)";
    cambios.push({ id: rec.id, fields: { [ESTADO_CAMPO]: `Revisar ubicación: el pin está a ${Math.round(dCiudad)} km de ${limpiarCiudad(f[F.ciudad])}${detalle}` } });
  }
  console.log(`Revisión: ${lejos} pines lejos de su ciudad, ${enCalleViejos} pines sobre la calle sin el número`);
}

for (let i = 0; i < cambios.length; i += 10) {
  await airtable("", { method: "PATCH", body: JSON.stringify({ records: cambios.slice(i, i + 10) }) });
}
console.log(`Coordenadas: ${ubicados} nuevas exactas, ${mejorados} aproximadas mejoradas a exactas, ${enCalle} sobre la calle sin el número, ${aproximados} aproximadas, ${sinUbicar} sin ubicar, ${avisos} con aviso de código postal`);

// --- Datos y fotos de los círculos publicados -------------------------------------
await mkdir(`${OUT}/data`, { recursive: true });
await mkdir(`${OUT}/fotos`, { recursive: true });
await copyFile("index.html", `${OUT}/index.html`);

const publicados = [];
const telInvalidos = [];
let fotosOk = 0, fotosError = 0;
for (const rec of records) {
  const f = rec.fields;
  if (!f[F.publicar]) continue;
  const lat = num(f[F.lat]), lng = num(f[F.lng]);
  if (lat === null || lng === null) continue;
  const id = f[F.id];
  let foto = "";
  const adj = Array.isArray(f[F.foto]) ? f[F.foto][0] : null;
  if (adj) {
    try {
      const url = adj.thumbnails?.large?.url || adj.url;
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status);
      const ext = (r.headers.get("content-type") || "").includes("png") ? "png" : "jpg";
      foto = `${id}.${ext}`;
      await writeFile(`${OUT}/fotos/${foto}`, Buffer.from(await r.arrayBuffer()));
      fotosOk++;
    } catch (e) { foto = ""; fotosError++; }
  }
  const contacto = [txt(f[F.nombrePila]), txt(f[F.apellido])].filter(Boolean).join(" ");
  const direccion = [txt(f[F.calle]), txt(f[F.ciudad]), txt(f[F.estado]), txt(f[F.cp]), txt(f[F.pais])].filter(Boolean).join(", ");
  const tel = txt(f[F.tel]) ? telefonoInternacional(f[F.tel], codigoPais(f[F.pais])) : null;
  if (txt(f[F.tel]) && !tel) telInvalidos.push(id);
  // "calle" va suelta: la ficha muestra solo lugar, calle y ciudad
  publicados.push({
    id, nombre: txt(f[F.nombre]), pais: txt(f[F.pais]), ciudad: txt(f[F.ciudad]), venue: txt(f[F.venue]), calle: txt(f[F.calle]),
    direccion, contacto, telefono: tel ? tel.numero : "", whatsapp: botonWhatsapp(f[F.whatsapp], tel), email: txt(f[F.email]),
    frecuencia: txt(f[F.frecuencia]), comentarios: txt(f[F.comentarios]),
    web: urlDe(f[F.web]),
    actualizado: txt(f[F.modificado]).slice(0, 10), foto, lat, lng,
    aprox: /aproximad|centro de/i.test(txt(f[ESTADO_ID])),   // ubicación aproximada: el mapa la muestra distinta
    sinDireccion: !limpiarCalle(f[F.calle])                  // no hay dirección real (Unknown, "contact for details", etc.)
  });
}
await writeFile(`${OUT}/data/circulos.json`, JSON.stringify(publicados));
console.log(`Publicados en el mapa: ${publicados.length} (fotos: ${fotosOk} ok, ${fotosError} con error)`);
console.log(`Botones de WhatsApp: ${publicados.filter(p => p.whatsapp).length} de ${publicados.filter(p => p.telefono).length} círculos con teléfono`);
console.log(`Teléfonos no válidos (sin botones de teléfono en el mapa): ${telInvalidos.length ? telInvalidos.join(", ") : "ninguno"}`);
