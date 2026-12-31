import { useState, useCallback, useRef, useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useConsumeIosShortcutDraft } from "@workspace/api-client-react";
import { Search, Plus, Pencil, Trash2, Check, X, Share2, Package, AlertTriangle, ShieldAlert, Clock, RefreshCw, XCircle, ShoppingBag, HandCoins, DollarSign, User, Store, Wallet, Undo2, CreditCard, Truck, Shuffle, Timer, BookOpen, Wand2, Sparkles, ShoppingCart, ChevronDown } from "lucide-react";
import { type FormaCartao, type FormaPagamento, TAXAS_CARTAO, LABELS_FORMA, liquidoCartao, isCartaoForma } from "../lib/formas-pagamento";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { generateExtratoBlob } from "@/lib/extrato-image";
import { fetchWithSession as fetch } from "@/lib/api-fetch";
import { EncomendasTab, FORNECEDORES } from "@/components/encomendas-tab";
import { PedidosTab } from "@/components/pedidos-tab";
import { IosShortcutSetupDialog } from "@/components/ios-shortcut-setup-dialog";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

const QUALIDADES = ["Diamond", "Gold Pro", "NN", "WEFIX", "INCELL", "ORI CHINA"];
const QUALIDADES_BATERIA = ["Skaiky", "Foxcomm", "Original China"];
const QUALIDADES_PERSONALIZADAS_STORAGE = "ismael-cell-qualidades-personalizadas";
const OUTRA_QUALIDADE_VALUE = "__qualidade_personalizada__";
const SUGESTOES_QUALIDADE: Array<{ palavra: string; opcoes: string[] }> = [
  { palavra: "bateria", opcoes: QUALIDADES_BATERIA },
];

type QualidadesPersonalizadas = {
  geral: string[];
  bateria: string[];
};

function normalizarNomeQualidade(qualidade: string): string {
  return qualidade
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

function qualidadeEhMarcadorSemAro(qualidade: string): boolean {
  return /^S\s*\/\s*A$/i.test(normalizarNomeQualidade(qualidade));
}

function incluirMarcadorSemAro(modelo: string): string {
  return /\bS\s*\/\s*A\b/i.test(modelo) ? modelo : `${modelo} S/A`;
}

function chaveQualidade(qualidade: string): string {
  return normalizarNomeQualidade(qualidade).toLocaleLowerCase("pt-BR");
}

function normalizarQualidadeImportada(qualidade: string): string {
  if (qualidadeEhMarcadorSemAro(qualidade)) return "";
  const chaveCompacta = normalizarNomeQualidade(qualidade)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleUpperCase("pt-BR")
    .replace(/[^A-Z0-9]/g, "");
  const aliases: Record<string, string> = {
    ORISA: "ORI CHINA",
    ORISAUNIVERSAL: "ORI CHINA",
    ORICHINA: "ORI CHINA",
    ORICHINAUNIVERSAL: "ORI CHINA",
    DIAMONDSUNIVERSALSA: "Diamond",
    DIAMONDUNIVERSALSA: "Diamond",
    TITANSA: "Titan",
  };
  if (aliases[chaveCompacta]) return aliases[chaveCompacta];
  return normalizarNomeQualidade(qualidade);
}

function modeloEhBateria(modelo: string): boolean {
  return modelo.normalize("NFKC").toLocaleLowerCase("pt-BR").includes("bateria");
}

function lerQualidadesPersonalizadas(): QualidadesPersonalizadas {
  try {
    const salvas = JSON.parse(localStorage.getItem(QUALIDADES_PERSONALIZADAS_STORAGE) ?? "[]");
    const normalizarLista = (lista: unknown): string[] => Array.isArray(lista)
      ? lista
          .filter((qualidade): qualidade is string => typeof qualidade === "string")
          .map(normalizarNomeQualidade)
          .filter(Boolean)
      : [];
    if (Array.isArray(salvas)) {
      return { geral: normalizarLista(salvas), bateria: [] };
    }
    return {
      geral: normalizarLista(salvas?.geral),
      bateria: normalizarLista(salvas?.bateria),
    };
  } catch {
    return { geral: [], bateria: [] };
  }
}

function mesclarQualidadesPersonalizadas(
  atuais: QualidadesPersonalizadas,
  novas: Array<{ modelo: string; qualidade: string }>,
): QualidadesPersonalizadas {
  const resultado: QualidadesPersonalizadas = {
    geral: [...atuais.geral],
    bateria: [...atuais.bateria],
  };
  for (const item of novas) {
    const categoria = modeloEhBateria(item.modelo) ? "bateria" : "geral";
    const qualidade = item.qualidade;
    const nome = normalizarNomeQualidade(qualidade);
    const chave = chaveQualidade(nome);
    const conhecidas = new Set([
      ...QUALIDADES,
      ...QUALIDADES_BATERIA,
      ...resultado[categoria],
    ].map(chaveQualidade));
    if (!nome || conhecidas.has(chave)) continue;
    resultado[categoria].push(nome);
  }
  return resultado;
}

interface Peca {
  id: number;
  modelo: string;
  qualidade: string;
  valor: string;
  valorCusto?: string;
  quantidade: number;
}

interface GarantiaPeca {
  id: number;
  pecaId: number | null;
  modelo: string;
  qualidade: string;
  valor: string | null;
  lojista: string;
  motivo: string;
  status: string;
  createdAt: string;
}

interface Venda {
  id: number;
  pecaId: number;
  modelo: string;
  qualidade: string;
  valor: string;
  tipo: string;
  createdAt: string;
  reembolsoAt?: string | null;
}

interface VendasResumo {
  vendas: Venda[];
  total: number;
  quantidade: number;
}

async function apiFetch(path: string, opts?: RequestInit) {
  const r = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts?.headers ?? {}) },
  });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { const j = await r.json(); msg = j?.error ?? j?.message ?? msg; } catch {}
    throw new Error(msg);
  }
  if (r.status === 204) return null;
  return r.json();
}

// Parse pt-BR money text ("1.234,56" → 1234.56) robustly, matching the backend.
function parsePtBR(val: string | null | undefined): number {
  let s = String(val ?? "").replace(/[^\d.,-]/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function formatMoney(val: string) {
  const n = parsePtBR(val);
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("pt-BR");
}

// Normaliza nome p/ comparação: minúsculo, sem acento, espaços únicos
function normNome(s: string): string {
  return (s ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let cur = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

// Considera nomes "parecidos" p/ sugerir juntar numa conta só
function nomeSimilar(a: string, b: string): boolean {
  const x = normNome(a), y = normNome(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 3 && (y.includes(x) || x.includes(y))) return true;
  const xf = x.split(" ")[0], yf = y.split(" ")[0];
  if (xf.length >= 3 && xf === yf) return true;
  return levenshtein(x, y) <= 2 && Math.min(x.length, y.length) >= 4;
}

// Busca incremental: cada palavra digitada precisa aparecer no nome salvo,
// permitindo encontrar "Cachi" em "CACHIMBO" e "Giv" em "Givanildo".
function nomeCombinaComBusca(busca: string, nome: string): boolean {
  const q = normNome(busca);
  const n = normNome(nome);
  if (q.length < 2 || !n) return false;
  return q.split(" ").filter(Boolean).every((palavra) => n.includes(palavra)) || nomeSimilar(q, n);
}

// ─── Peca Form ────────────────────────────────────────────────────────────────

type FormaInvest = "dinheiro" | "pix";

// Botão dinheiro/pix para dizer como o investimento (custo) foi pago.
function InvestimentoToggle({ value, onChange }: { value: FormaInvest; onChange: (f: FormaInvest) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {(["dinheiro", "pix"] as const).map((f) => (
        <button
          key={f}
          type="button"
          onClick={() => onChange(f)}
          className={`h-9 rounded-lg border text-sm font-semibold transition ${
            value === f
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-white text-muted-foreground border-input hover:bg-muted"
          }`}
        >
          {f === "dinheiro" ? "💵 Dinheiro" : "📱 PIX"}
        </button>
      ))}
    </div>
  );
}

// Destino do cadastro: vai direto pro estoque (já chegou) ou fica aguardando (encomenda).
type Destino = "estoque" | "encomenda";

// Payload de salvar peça — quando destino=encomenda carrega fornecedor + os dois preços.
type PecaSavePayload = Omit<Peca, "id"> & {
  formaInvestimento?: FormaInvest;
  destino?: Destino;
  fornecedor?: string;
  valorCliente?: string;
  valorLojista?: string;
};

// Escolha do fornecedor (lista fixa + OUTROS por texto livre).
function FornecedorSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const fixos = FORNECEDORES.filter((f) => f !== "OUTROS");
  const [escolha, setEscolha] = useState<string>(() =>
    value === "" ? "" : fixos.includes(value) ? value : "OUTROS",
  );
  return (
    <div className="space-y-2">
      <Select
        value={escolha}
        onValueChange={(v) => { setEscolha(v); onChange(v === "OUTROS" ? "" : v); }}
      >
        <SelectTrigger className="h-9"><SelectValue placeholder="Escolha o fornecedor" /></SelectTrigger>
        <SelectContent>
          {FORNECEDORES.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}
        </SelectContent>
      </Select>
      {escolha === "OUTROS" && (
        <Input placeholder="Nome do fornecedor" value={value} onChange={(e) => onChange(e.target.value)} className="h-9" />
      )}
    </div>
  );
}

// Botão "Já chegou" (estoque) vs "Encomenda" (aguardando).
function DestinoToggle({ value, onChange }: { value: Destino; onChange: (d: Destino) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {([["estoque", "✅ Já chegou"], ["encomenda", "🚚 Encomenda"]] as const).map(([d, label]) => (
        <button
          key={d}
          type="button"
          onClick={() => onChange(d)}
          className={`h-10 rounded-lg border text-sm font-semibold transition ${
            value === d
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-white text-muted-foreground border-input hover:bg-muted"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

interface PecaFormProps {
  initial?: Partial<Peca>;
  onSave: (data: PecaSavePayload) => void;
  onCancel: () => void;
  loading: boolean;
  pedirInvestimento?: boolean;
  existentes?: Peca[];
  qualidadesPersonalizadas: QualidadesPersonalizadas;
  onAdicionarEstoque?: (peca: Peca, qtd: number, custo: string, forma: string) => void;
  adicionandoEstoque?: boolean;
}

function PecaForm({ initial, onSave, onCancel, loading, pedirInvestimento, existentes = [], qualidadesPersonalizadas, onAdicionarEstoque, adicionandoEstoque }: PecaFormProps) {
  const [modelo, setModelo] = useState(initial?.modelo ?? "");
  const [modeloEmFoco, setModeloEmFoco] = useState(false);
  const [qualidade, setQualidade] = useState(initial?.qualidade ?? "");
  const [outraQualidadeAtiva, setOutraQualidadeAtiva] = useState(false);
  const [valor, setValor] = useState(initial?.valor ?? "");
  const [quantidade, setQuantidade] = useState(String(initial?.quantidade ?? 1));
  const [custo, setCusto] = useState(initial?.valorCusto ?? "");
  const [precoSugerido, setPrecoSugerido] = useState<number | null>(null);
  // Estado para modo "adicionar ao estoque de existente"
  const [adQtd, setAdQtd] = useState("1");
  const [adCusto, setAdCusto] = useState("");
  const [adForma, setAdForma] = useState<FormaInvest>("dinheiro");
  const [formaInvest, setFormaInvest] = useState<FormaInvest>("dinheiro");
  const [destino, setDestino] = useState<Destino>("estoque");
  const [fornecedor, setFornecedor] = useState("");
  const [valorLojista, setValorLojista] = useState("");

  // ── IA: normalizar modelo ─────────────────────────────────────────────────
  const [normalizando, setNormalizando] = useState(false);
  const [normAI, setNormAI] = useState<{
    normalizado: string;
    modelosCompativeis: string[];
    matchId: number | null;
    matchModelo: string | null;
    modelosFaltando: string[];
  } | null>(null);

  const normalizarComIA = async () => {
    if (!modelo.trim() || normalizando) return;
    setNormalizando(true);
    setNormAI(null);
    try {
      const r = await fetch(`${BASE}/api/pecas/normalizar-modelo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelo: modelo.trim(),
          existentes: existentes.map((p) => ({ id: p.id, modelo: p.modelo })),
        }),
      });
      if (!r.ok) { const e = await r.json(); throw new Error(e.error ?? "erro"); }
      const data = await r.json();
      const matchPeca = data.matchId ? existentes.find((p) => p.id === data.matchId) : null;
      setNormAI({
        normalizado: data.normalizado,
        modelosCompativeis: data.modelosCompativeis,
        matchId: data.matchId ?? null,
        matchModelo: matchPeca?.modelo ?? null,
        modelosFaltando: data.modelosFaltando ?? [],
      });
    } catch (e: unknown) {
      alert((e as Error).message ?? "Erro ao consultar a IA");
    } finally {
      setNormalizando(false);
    }
  };

  const aplicarNomeIA = () => {
    if (!normAI) return;
    setModelo(normAI.normalizado);
    setNormAI(null);
  };

  const atualizarPecaExistente = async () => {
    if (!normAI?.matchId || !normAI.normalizado) return;
    try {
      const r = await fetch(`${BASE}/api/pecas/${normAI.matchId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelo: normAI.normalizado }),
      });
      if (!r.ok) throw new Error("erro ao atualizar");
      setNormAI(null);
      alert(`✅ Peça atualizada para: ${normAI.normalizado}`);
    } catch {
      alert("Não foi possível atualizar a peça existente.");
    }
  };

  const calcularSugestao = (custoStr: string) => {
    const c = parseFloat(custoStr.replace(",", "."));
    if (isNaN(c) || c <= 0) { setPrecoSugerido(null); return; }
    const maoDeObra = c <= 90 ? 40 : 30;
    let preco = c * 2 + maoDeObra;
    preco = Math.round(preco / 5) * 5;
    setPrecoSugerido(preco);
  };

  const aplicarSugestao = () => {
    if (precoSugerido !== null) setValor(String(precoSugerido).replace(".", ","));
  };

  // Bloqueia cadastro de modelo+qualidade duplicado.
  const normalizar = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  const modeloNorm = normalizar(modelo);
  const modeloOriginalNorm = normalizar(initial?.modelo ?? "");
  const isEdicao = !!initial?.id;

  // Duplicado real = mesmo modelo E mesma qualidade já cadastrados
  const duplicada = modeloNorm.length >= 3 && qualidade
    ? existentes.find((p) => {
        if (isEdicao && p.id === initial!.id) return false;
        if (modeloOriginalNorm && normalizar(p.modelo) === modeloOriginalNorm) return false;
        return normalizar(p.modelo) === modeloNorm && p.qualidade === qualidade;
      })
    : undefined;

  // Aviso suave = mesmo modelo mas qualidade diferente (não bloqueia)
  const mesmoModeloOutraQual = modeloNorm.length >= 3 && !duplicada
    ? existentes.filter((p) => {
        if (isEdicao && p.id === initial!.id) return false;
        if (modeloOriginalNorm && normalizar(p.modelo) === modeloOriginalNorm) return false;
        return normalizar(p.modelo) === modeloNorm;
      })
    : [];

  // Sugestões de modelos existentes para o autocomplete
  const modeloSugestoes = modeloNorm.length >= 2 && !duplicada
    ? [...new Map(
        existentes
          .filter((p) => {
            if (isEdicao && p.id === initial!.id) return false;
            const pn = normalizar(p.modelo);
            return pn.includes(modeloNorm) || modeloNorm.includes(pn.slice(0, modeloNorm.length));
          })
          .map((p) => [normalizar(p.modelo), p])
      ).values()]
      .slice(0, 5)
    : [];

  const quantidadeNumerica = quantidade.trim() === "" ? null : Number(quantidade);
  const quantidadeInvalida = quantidadeNumerica === null ||
    !Number.isSafeInteger(quantidadeNumerica) ||
    quantidadeNumerica < (isEdicao ? 0 : 1);

    const submit = () => {
    const qualidadeFinal = outraQualidadeAtiva ? normalizarNomeQualidade(qualidade) : qualidade;
      if (duplicada) return;
    if (!modelo.trim() || !qualidadeFinal || !valor.trim()) return;
      if (quantidadeInvalida || quantidadeNumerica === null) return;
    if (pedirInvestimento && destino === "encomenda" && (!fornecedor.trim() || !valorLojista.trim())) return;
    onSave({
      modelo: modelo.trim(),
      qualidade: qualidadeFinal,
      valor: valor.trim(),
      valorCusto: custo.trim(),
      quantidade: quantidadeNumerica,
      ...(pedirInvestimento ? { formaInvestimento: formaInvest, destino, fornecedor: fornecedor.trim(), valorLojista: valorLojista.trim() } : {}),
    });
  };
  const lower = modelo.toLowerCase();
  const match = SUGESTOES_QUALIDADE.find((s) => lower.includes(s.palavra));
  const categoriaQualidade = match ? "bateria" : "geral";
  const qualidadesAtivas = [...new Map(
    [
      ...(match ? match.opcoes : QUALIDADES),
      ...qualidadesPersonalizadas[categoriaQualidade],
      ...existentes
        .filter((peca) => modeloEhBateria(peca.modelo) === Boolean(match))
        .map((peca) => peca.qualidade),
    ]
      .map(normalizarNomeQualidade)
      .filter((nome) => nome && nome !== OUTRA_QUALIDADE_VALUE)
      .map((nome) => [chaveQualidade(nome), nome] as const),
  ).values(), OUTRA_QUALIDADE_VALUE];

  return (
    <div className="bg-muted/40 rounded-xl p-4 space-y-3 border">
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Modelo / Peça</label>
          <div className="flex gap-1.5">
            <div className="relative flex-1">
              <Input
                placeholder="Ex: Tela A03 Core, Bateria S21..."
                value={modelo}
                onFocus={() => setModeloEmFoco(true)}
                onBlur={() => window.setTimeout(() => setModeloEmFoco(false), 200)}
                onChange={(e) => {
                  setModelo(e.target.value);
                  setQualidade("");
                  setOutraQualidadeAtiva(false);
                  setNormAI(null);
                }}
              />
              {modeloEmFoco && modeloSugestoes.length > 0 && (
                <div className="absolute z-50 left-0 right-0 mt-1 bg-white border rounded-lg shadow-lg overflow-hidden">
                  {modeloSugestoes.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => { setModelo(p.modelo); setQualidade(p.qualidade); setOutraQualidadeAtiva(false); setModeloEmFoco(false); }}
                      className="w-full text-left px-3 py-2 hover:bg-muted flex items-center justify-between gap-2"
                    >
                      <span className="text-xs font-medium">{p.modelo}</span>
                      <span className="text-[11px] text-muted-foreground shrink-0">{p.qualidade} · {p.quantidade} un.</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={normalizarComIA}
              disabled={!modelo.trim() || normalizando}
              title="Normalizar nome com IA e encontrar modelos compatíveis"
              className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg border border-violet-300 bg-violet-50 text-violet-700 text-xs font-semibold hover:bg-violet-100 disabled:opacity-40 transition-colors"
            >
              {normalizando
                ? <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                : <Wand2 className="w-3.5 h-3.5" />}
              {normalizando ? "IA..." : "IA"}
            </button>
          </div>

          {/* ── Card resultado IA ────────────────────────────────────────── */}
          {normAI && (
            <div className="mt-2 rounded-xl border border-violet-200 bg-violet-50 p-3 space-y-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-violet-600 shrink-0" />
                <span className="text-xs font-bold text-violet-800">Sugestão da IA</span>
                <button type="button" onClick={() => setNormAI(null)} className="ml-auto text-violet-400 hover:text-violet-700">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Nome normalizado */}
              <div className="rounded-lg bg-white border border-violet-200 px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-gray-800 leading-snug">{normAI.normalizado}</span>
                <button
                  type="button"
                  onClick={aplicarNomeIA}
                  className="shrink-0 text-[10px] font-bold bg-violet-600 text-white px-2.5 py-1 rounded-lg hover:bg-violet-700 transition-colors"
                >
                  Usar este nome
                </button>
              </div>

              {/* Match com peça existente */}
              {normAI.matchId && normAI.matchModelo && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 space-y-1.5">
                  <p className="text-[11px] text-amber-800 font-semibold">
                    🔍 Peça similar já existe no estoque:
                  </p>
                  <p className="text-[11px] text-amber-700 font-medium">"{normAI.matchModelo}"</p>
                  {normAI.modelosFaltando.length > 0 && (
                    <p className="text-[10px] text-amber-600">
                      Modelos faltando: <b>{normAI.modelosFaltando.join(", ")}</b>
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={atualizarPecaExistente}
                    className="w-full text-[11px] font-bold bg-amber-500 text-white py-1.5 rounded-lg hover:bg-amber-600 transition-colors"
                  >
                    ✏️ Atualizar nome da peça existente
                  </button>
                </div>
              )}

              {/* Modelos compatíveis */}
              {normAI.modelosCompativeis.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {normAI.modelosCompativeis.map((m) => (
                    <span key={m} className="text-[10px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded font-medium">{m}</span>
                  ))}
                </div>
              )}
            </div>
          )}
          {duplicada && (
            <div className="mt-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 space-y-2">
              <div className="flex items-center gap-1.5">
                <Package className="w-4 h-4 text-blue-600 shrink-0" />
                <p className="text-xs text-blue-800 font-semibold">
                  {duplicada.modelo} — {duplicada.qualidade} já tem {duplicada.quantidade} un. em estoque.
                </p>
              </div>
              <p className="text-[11px] text-blue-700">Adicionar mais unidades a essa peça:</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-medium text-blue-700">Qtd a adicionar</label>
                  <Input type="number" min={1} value={adQtd} onChange={(e) => setAdQtd(e.target.value)} className="h-8 text-sm mt-0.5" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-blue-700">Custo unit. (R$)</label>
                  <Input inputMode="decimal" placeholder="Ex: 60,00" value={adCusto} onChange={(e) => setAdCusto(e.target.value)} className="h-8 text-sm mt-0.5" />
                </div>
              </div>
              {adCusto.trim() && (
                <div>
                  <label className="text-[10px] font-medium text-blue-700 mb-1 block">Paguei em</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(["dinheiro", "pix"] as FormaInvest[]).map((f) => (
                      <button key={f} type="button" onClick={() => setAdForma(f)}
                        className={`flex items-center justify-center gap-1 rounded-lg border py-1 text-xs font-semibold transition-colors ${adForma === f ? "bg-blue-600 text-white border-blue-600" : "bg-white text-blue-700 border-blue-300 hover:bg-blue-50"}`}>
                        {f === "dinheiro" ? "💵 Dinheiro" : "📲 PIX"}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10px] text-blue-600 mt-1">Vai lançar o custo como saída no caixa.</p>
                </div>
              )}
              <button
                type="button"
                disabled={adicionandoEstoque}
                onClick={() => onAdicionarEstoque?.(duplicada, parseInt(adQtd) || 1, adCusto.trim(), adCusto.trim() ? adForma : "")}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {adicionandoEstoque ? <><RefreshCw className="w-3.5 h-3.5 animate-spin" /> Salvando...</> : <>📦 Adicionar {adQtd || 1} un. ao estoque</>}
              </button>
            </div>
          )}
          {mesmoModeloOutraQual.length > 0 && (
            <div className="mt-1.5 flex items-start gap-1.5 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2">
              <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-700">
                <b>Já existe este modelo no estoque</b> com outra qualidade:{" "}
                {mesmoModeloOutraQual.map((p) => `${p.qualidade} (${p.quantidade} un.)`).join(", ")}.
                Você pode cadastrar uma qualidade diferente.
              </p>
            </div>
          )}
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Qualidade</label>
          <Select
            value={outraQualidadeAtiva ? OUTRA_QUALIDADE_VALUE : qualidade}
            onValueChange={(value) => {
              if (value === OUTRA_QUALIDADE_VALUE) {
                setOutraQualidadeAtiva(true);
                setQualidade("");
                return;
              }
              setOutraQualidadeAtiva(false);
              setQualidade(value);
            }}
          >
            <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
            <SelectContent>
              {qualidadesAtivas.map((q) => (
                <SelectItem key={q} value={q}>
                  {q === OUTRA_QUALIDADE_VALUE ? "OUTRA" : q}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {outraQualidadeAtiva && (
            <Input
              className="mt-2"
              placeholder="Digite o nome da nova qualidade"
              value={qualidade}
              onChange={(e) => setQualidade(normalizarNomeQualidade(e.target.value))}
              autoComplete="off"
            />
          )}
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Quantidade em Estoque</label>
          <Input
            type="number"
            min={isEdicao ? 0 : 1}
            step={1}
            placeholder={isEdicao ? "0" : "1"}
            value={quantidade}
            onChange={(e) => setQuantidade(e.target.value)}
          />
          {isEdicao && <p className="mt-1 text-[11px] text-muted-foreground">Peças esgotadas podem continuar com quantidade zero.</p>}
        </div>
        <div className="col-span-2 bg-white border border-dashed border-primary/30 rounded-lg p-3 space-y-2">
          <p className="text-xs font-semibold text-primary uppercase tracking-wide">Calculadora de Preço</p>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Meu custo (R$)</label>
              <Input placeholder="Ex: 60,00" value={custo} onChange={(e) => { setCusto(e.target.value); calcularSugestao(e.target.value); }} />
            </div>
            {precoSugerido !== null && (
              <button type="button" onClick={aplicarSugestao} className="shrink-0 flex items-center gap-1.5 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 text-xs font-semibold px-3 py-2 rounded-lg transition-colors">
                💡 R$ {precoSugerido} — usar
              </button>
            )}
          </div>
          {precoSugerido !== null && (
            <p className="text-xs text-muted-foreground">Custo {custo} → venda sugerida <strong>R$ {precoSugerido}</strong></p>
          )}
          {pedirInvestimento && (
            <div className="pt-1 border-t border-dashed border-primary/20 space-y-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Paguei esse custo em</label>
                <InvestimentoToggle value={formaInvest} onChange={setFormaInvest} />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Esse pedido chegou?</label>
                <DestinoToggle value={destino} onChange={setDestino} />
              </div>
              {destino === "encomenda" ? (
                <div className="space-y-2 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                  <p className="text-[11px] text-amber-700 font-medium">A saída será lançada no caixa quando você confirmar a chegada.</p>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground mb-1 block">Fornecedor</label>
                    <FornecedorSelect value={fornecedor} onChange={setFornecedor} />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground mb-1 block">Preço lojista (R$)</label>
                    <Input placeholder="Ex: 85,00" value={valorLojista} onChange={(e) => setValorLojista(e.target.value)} className="h-9" />
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">Vai lançar o custo como <b>saída</b> no caixa agora.</p>
              )}
            </div>
          )}
        </div>
        <div className="col-span-2">
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Valor de Venda (R$)</label>
          <Input placeholder="120,00" value={valor} onChange={(e) => setValor(e.target.value)} />
        </div>
      </div>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={loading}><X className="w-4 h-4 mr-1" /> Cancelar</Button>
        <Button size="sm" onClick={submit} disabled={loading || !!duplicada || !modelo.trim() || !qualidade || !valor.trim() || quantidadeInvalida || (pedirInvestimento && destino === "encomenda" && (!fornecedor.trim() || !valorLojista.trim()))}>
          <Check className="w-4 h-4 mr-1" /> {loading ? "Salvando..." : "Salvar"}
        </Button>
      </div>
    </div>
  );
}

// ─── Garantia Form ────────────────────────────────────────────────────────────

interface GarantiaFormProps {
  onSave: (data: { modelo: string; qualidade: string; lojista: string; motivo: string }) => void;
  onCancel: () => void;
  loading: boolean;
}

function GarantiaForm({ onSave, onCancel, loading }: GarantiaFormProps) {
  const [modelo, setModelo] = useState("");
  const [qualidade, setQualidade] = useState("");
  const [lojista, setLojista] = useState("");
  const [motivo, setMotivo] = useState("");

  const lower = modelo.toLowerCase();
  const match = SUGESTOES_QUALIDADE.find((s) => lower.includes(s.palavra));
  const qualidadesAtivas = match ? match.opcoes : QUALIDADES;

  const submit = () => {
    if (!modelo.trim() || !qualidade || !lojista.trim() || !motivo.trim()) return;
    onSave({ modelo: modelo.trim(), qualidade, lojista: lojista.trim(), motivo: motivo.trim() });
  };

  return (
    <div className="bg-muted/40 rounded-xl p-4 space-y-3 border border-amber-200 bg-amber-50/30">
      <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide flex items-center gap-1.5">
        <ShieldAlert className="w-3.5 h-3.5" /> Registrar Devolução
      </p>
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Modelo / Peça devolvida</label>
          <Input placeholder="Ex: Tela A03 Core..." value={modelo} onChange={(e) => { setModelo(e.target.value); setQualidade(""); }} />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Qualidade</label>
          <Select value={qualidade} onValueChange={setQualidade}>
            <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
            <SelectContent>
              {qualidadesAtivas.map((q) => <SelectItem key={q} value={q}>{q}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Nome do Lojista</label>
          <Input placeholder="Nome do lojista" value={lojista} onChange={(e) => setLojista(e.target.value)} />
        </div>
        <div className="col-span-2">
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Motivo da devolução</label>
          <Textarea placeholder="Descreva o problema relatado..." value={motivo} onChange={(e) => setMotivo(e.target.value)} className="resize-none h-20" />
        </div>
      </div>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={loading}><X className="w-4 h-4 mr-1" /> Cancelar</Button>
        <Button size="sm" onClick={submit} disabled={loading || !modelo.trim() || !qualidade || !lojista.trim() || !motivo.trim()} className="bg-amber-600 hover:bg-amber-700 text-white">
          <Check className="w-4 h-4 mr-1" /> {loading ? "Salvando..." : "Registrar"}
        </Button>
      </div>
    </div>
  );
}

// ─── Status badge ─────────────────────────────────────────────────────────────

const STATUS_CONFIG: Record<string, { label: string; className: string; icon: React.ReactNode }> = {
  pendente: { label: "Pendente", className: "bg-amber-100 text-amber-700 border-amber-300", icon: <Clock className="w-3 h-3" /> },
  trocado:  { label: "Trocado",  className: "bg-green-100 text-green-700 border-green-300",  icon: <RefreshCw className="w-3 h-3" /> },
  recusado: { label: "Recusado", className: "bg-red-100 text-red-700 border-red-300",         icon: <XCircle className="w-3 h-3" /> },
};

function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.pendente;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full border ${cfg.className}`}>
      {cfg.icon}{cfg.label}
    </span>
  );
}

// ─── Preview Lojista Dialog ───────────────────────────────────────────────────

interface PreviewLojistaDialogProps {
  open: boolean;
  data: Omit<Peca, "id"> | null;
  onConfirm: (precoLojista: string) => void;
  onCancel: () => void;
  onVoltar: () => void;
  loading: boolean;
}

function sugestaoPrecoLojista(custoStr: string): string {
  const c = parseFloat((custoStr ?? "").replace(",", "."));
  if (isNaN(c) || c <= 0) return "";
  let preco = c * 1.7;
  preco = Math.round(preco / 5) * 5;
  return String(preco).replace(".", ",");
}

function PreviewLojistaDialog({ open, data, onConfirm, onCancel, onVoltar, loading }: PreviewLojistaDialogProps) {
  const [precoLojista, setPrecoLojista] = useState("");
  const sugestao = data ? sugestaoPrecoLojista(data.valorCusto ?? "") : "";

  useEffect(() => {
    if (open && data) {
      const s = sugestaoPrecoLojista(data.valorCusto ?? "");
      setPrecoLojista(s);
    }
  }, [open, data]);

  if (!data) return null;

  const podeConfirmar = precoLojista.trim().length > 0 && !loading;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !loading) onCancel(); }}>
      <DialogContent className="max-w-md p-0 overflow-hidden">
        <div className="bg-gradient-to-br from-blue-600 to-indigo-700 text-white px-5 py-4">
          <DialogHeader>
            <DialogTitle className="text-white flex items-center gap-2">
              <Store className="w-5 h-5" />
              Cadastrar também no Lojista?
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-blue-100 mt-1">
            Vamos criar a peça gêmea no setor Lojista. Só falta o preço.
          </p>
        </div>

        <div className="p-5 space-y-4">
          <div className="bg-muted/40 rounded-xl border p-3 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Produto</div>
            <div className="font-semibold text-base">{data.modelo}</div>
            <div className="grid grid-cols-2 gap-2 text-xs pt-1">
              <div className="bg-white border rounded-lg px-2.5 py-1.5">
                <div className="text-[10px] font-medium text-muted-foreground uppercase">Qualidade</div>
                <div className="font-semibold">{data.qualidade}</div>
              </div>
              <div className="bg-white border rounded-lg px-2.5 py-1.5">
                <div className="text-[10px] font-medium text-muted-foreground uppercase">Estoque</div>
                <div className="font-semibold">{data.quantidade} un.</div>
              </div>
              <div className="bg-white border rounded-lg px-2.5 py-1.5">
                <div className="text-[10px] font-medium text-muted-foreground uppercase">Custo</div>
                <div className="font-semibold text-blue-700">
                  {data.valorCusto ? formatMoney(data.valorCusto) : "—"}
                </div>
              </div>
              <div className="bg-white border rounded-lg px-2.5 py-1.5">
                <div className="text-[10px] font-medium text-muted-foreground uppercase">Preço cliente</div>
                <div className="font-semibold text-green-700">{formatMoney(data.valor)}</div>
              </div>
            </div>
          </div>

          <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-3 space-y-2">
            <label className="text-xs font-bold uppercase tracking-wide text-amber-800 flex items-center gap-1.5">
              <DollarSign className="w-3.5 h-3.5" />
              Preço lojista (R$)
            </label>
            <Input
              autoFocus
              placeholder="Ex: 85,00"
              value={precoLojista}
              onChange={(e) => setPrecoLojista(e.target.value)}
              className="bg-white text-base font-semibold"
            />
            {sugestao && (
              <button
                type="button"
                onClick={() => setPrecoLojista(sugestao)}
                className="text-xs text-amber-800 hover:text-amber-900 underline"
              >
                💡 Sugestão baseada no custo: R$ {sugestao}
              </button>
            )}
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <Button
              size="lg"
              className="w-full bg-blue-600 hover:bg-blue-700"
              onClick={() => onConfirm(precoLojista.trim())}
              disabled={!podeConfirmar}
            >
              <Check className="w-4 h-4 mr-1.5" />
              {loading ? "Salvando..." : "Confirmar e salvar nos dois"}
            </Button>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="flex-1" onClick={onVoltar} disabled={loading}>
                <Pencil className="w-3.5 h-3.5 mr-1" /> Voltar e editar
              </Button>
              <Button size="sm" variant="ghost" className="flex-1 text-muted-foreground" onClick={onCancel} disabled={loading}>
                <X className="w-3.5 h-3.5 mr-1" /> Cancelar
              </Button>
            </div>
          </div>
        </div>

      </DialogContent>
    </Dialog>
  );
}

// ─── Importar Nota do Fornecedor ──────────────────────────────────────────────

interface ImportRow {
  modelo: string;
  modeloOriginal?: string;
  qualidade: string;
  qualidadeImportadaOriginal?: string;
  quantidade: string;
  valorCusto: string;
  valorCliente: string;
  valorLojista: string;
  correcaoPecaId?: number;
  correcaoGemeaId?: number;
  correcaoModeloAntigo?: string;
  aplicarCorrecao?: boolean;
  correcaoManual?: boolean;
  buscaCorrecao?: string;
  modoNomeCompleto?: boolean;
  qualidadeOutraAtiva?: boolean;
  expansaoCompatibilidadePecaId?: number;
  expansaoCompatibilidadeGemeaId?: number;
  modeloCompatibilidadeBase?: string;
  vinculoAutoProcessado?: boolean;
  vinculoEditadoPeloUsuario?: boolean;
}

interface ImportarNotaDraft {
  rows: ImportRow[];
  formaInvest: FormaInvest;
  destino: Destino;
  fornecedor: string;
}

interface PecaExistenteImport {
  id: number;
  gemeaId?: number;
  modelo: string;
  qualidade: string;
}

function montarPecasExistentesImport(
  cliente: Peca[],
  lojista: Peca[],
): PecaExistenteImport[] {
  const porIdentidade = new Map<string, PecaExistenteImport>();
  const chave = (peca: Pick<Peca, "modelo" | "qualidade">) =>
    `${peca.modelo.trim().toLocaleLowerCase("pt-BR")}|${chaveQualidade(peca.qualidade)}`;

  for (const peca of cliente) {
    const identidade = chave(peca);
    const gemea = lojista.find((candidata) => chave(candidata) === identidade);
    const atual = porIdentidade.get(identidade);
    if (!atual || (!atual.gemeaId && gemea)) {
      porIdentidade.set(identidade, {
        id: peca.id,
        gemeaId: gemea?.id,
        modelo: peca.modelo,
        qualidade: peca.qualidade,
      });
    }
  }

  for (const peca of lojista) {
    const identidade = chave(peca);
    const atual = porIdentidade.get(identidade);
    if (atual) {
      if (!atual.gemeaId) porIdentidade.set(identidade, { ...atual, gemeaId: peca.id });
      continue;
    }
    porIdentidade.set(identidade, {
      id: peca.id,
      modelo: peca.modelo,
      qualidade: peca.qualidade,
    });
  }

  return [...porIdentidade.values()];
}

const PALAVRAS_GENERICAS_PECA = new Set([
  "TELA", "DISPLAY", "LCD", "TOUCH", "FRONTAL", "MODULO", "PECA",
  "BATERIA", "PLACA", "CONECTOR", "FLEX", "ARO", "DO", "DA", "DE",
]);

function tokensModeloImport(modelo: string): string[] {
  return modelo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((parte) => parte && !PALAVRAS_GENERICAS_PECA.has(parte));
}

function acrescentarModelosCompativeis(modeloExistente: string, modeloImportado: string): string {
  const normalizarParte = (parte: string) => parte
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleUpperCase("pt-BR")
    .replace(/[^A-Z0-9]/g, "");
  const partesExistentes = modeloExistente.split("/").map((parte) => parte.trim()).filter(Boolean);
  const partesIncluidas = new Set(partesExistentes.map(normalizarParte));
  const novasPartes = modeloImportado
    .split("/")
    .map((parte) => parte.trim())
    .filter((parte) => {
      const chave = normalizarParte(parte);
      if (!chave || partesIncluidas.has(chave)) return false;
      partesIncluidas.add(chave);
      return true;
    });
  return novasPartes.length
    ? `${modeloExistente.trim()}/${novasPartes.join("/")}`
    : modeloExistente;
}

const MARCAS_MODELO_IMPORT = new Set([
  "SAM", "SAN", "SAMSUNG", "APPLE", "MOTOROLA", "MOTO", "XIAOMI", "REDMI", "REDM", "POCO", "REALME", "REALM",
  "OPPO", "VIVO", "HUAWEI", "HONOR", "GOOGLE", "PIXEL", "ONEPLUS", "LG",
  "SONY", "NOKIA", "ASUS", "TECNO", "INFINIX", "TCL", "ALCATEL", "ZTE", "LENOVO",
]);

function tokensIdentidadeModeloImport(modelo: string): string[] {
  return modelo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((token) => Boolean(token) && !MARCAS_MODELO_IMPORT.has(token));
}

function marcaModeloImport(modelo: string): string | null {
  return marcasModeloImport(modelo)[0] ?? null;
}

function marcasModeloImport(modelo: string): string[] {
  const aliases: Record<string, string> = {
    SAM: "SAMSUNG",
    SAN: "SAMSUNG",
    MOTO: "MOTOROLA",
    REDM: "REDMI",
    REALM: "REALME",
  };
  const marcas = modelo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((token) => MARCAS_MODELO_IMPORT.has(token))
    .map((token) => aliases[token] ?? token);
  return [...new Set(marcas)];
}

function codigosModeloImport(modelo: string): string[] {
  const normalizado = modelo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  const encontrados = normalizado.match(/\b[A-Z]{1,8}\s*\d{1,5}[A-Z0-9]*\b/g) ?? [];
  return [...new Set(encontrados.map((codigo) => codigo.replace(/\s+/g, "")))];
}

function categoriaProdutoImport(modelo: string): string | null {
  const texto = ` ${modelo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ")} `;
  if (/\sBATERIA\s/.test(texto)) return "bateria";
  if (/\s(TELA|DISPLAY|LCD|TOUCH|FRONTAL|MODULO)\s/.test(texto)) return "tela";
  if (/\s(CONECTOR|PLACA|FLEX)\s/.test(texto)) return "outro";
  return null;
}

function marcasCompativeisImport(modeloA: string, modeloB: string): boolean {
  const marcasA = marcasModeloImport(modeloA);
  const marcasB = marcasModeloImport(modeloB);
  return !marcasA.length || !marcasB.length || marcasA.some((marca) => marcasB.includes(marca));
}

function modeloContemIdentidadeImport(modeloA: string, modeloB: string): boolean {
  if (!marcasCompativeisImport(modeloA, modeloB)) return false;
  const categoriaA = categoriaProdutoImport(modeloA);
  const categoriaB = categoriaProdutoImport(modeloB);
  if (categoriaA && categoriaB && categoriaA !== categoriaB) return false;
  const codigosA = codigosModeloImport(modeloA);
  const codigosB = new Set(codigosModeloImport(modeloB));
  if (!codigosA.length || !codigosB.size) return false;

  // Não associe uma peça com aro a outra sem aro, mesmo quando o modelo coincide.
  const comAroA = /\bC\s*\/\s*A\b/i.test(modeloA);
  const comAroB = /\bC\s*\/\s*A\b/i.test(modeloB);
  const semAroA = /\bS\s*\/\s*A\b/i.test(modeloA);
  const semAroB = /\bS\s*\/\s*A\b/i.test(modeloB);
  if (comAroA !== comAroB || semAroA !== semAroB) return false;

  return codigosA.some((codigo) => codigosB.has(codigo));
}

function correcaoMarcaPrefixoSegura(modeloAntigo: string, modeloNovo: string): boolean {
  const antigo = tokensModeloImport(modeloAntigo);
  const novo = tokensModeloImport(modeloNovo);
  const marcaAntiga = MARCAS_MODELO_IMPORT.has(antigo[0] ?? "") ? antigo[0] : undefined;
  const marcaNova = MARCAS_MODELO_IMPORT.has(novo[0] ?? "") ? novo[0] : undefined;
  if (!marcaAntiga || (marcaNova && marcaNova !== marcaAntiga)) return false;

  const identidadeAntiga = marcaAntiga ? antigo.slice(1) : antigo;
  const identidadeNova = marcaNova ? novo.slice(1) : novo;
  const chave = identidadeAntiga.join("");
  return (
    identidadeAntiga.length >= 2 &&
    chave.length >= 5 &&
    /[A-Z]/.test(chave) &&
    /\d/.test(chave) &&
    identidadeAntiga.join("|") === identidadeNova.join("|")
  );
}

function expansaoModeloImportSegura(modeloAntigo: string, modeloNovo: string): boolean {
  if (correcaoMarcaPrefixoSegura(modeloAntigo, modeloNovo)) return true;
  const antigo = tokensModeloImport(modeloAntigo);
  const novo = tokensModeloImport(modeloNovo);
  const chaveAntiga = antigo.join("");
  const chaveNova = novo.join("");
  return (
    chaveAntiga.length >= 3 &&
    chaveAntiga !== chaveNova &&
    /[A-Z]/.test(chaveAntiga) &&
    /\d/.test(chaveAntiga) &&
    novo.some((_, inicio) =>
      antigo.every((token, deslocamento) => novo[inicio + deslocamento] === token),
    )
  );
}

function mesmoModeloImport(modeloA: string | undefined, modeloB: string): boolean {
  if (!marcasCompativeisImport(modeloA ?? "", modeloB)) return false;
  const identidadeA = tokensIdentidadeModeloImport(modeloA ?? "");
  const identidadeB = tokensIdentidadeModeloImport(modeloB);
  const chaveA = identidadeA.join("|");
  const chaveB = identidadeB.join("|");
  return (
    chaveA.replace(/\|/g, "").length >= 3 &&
    chaveA === chaveB
  );
}

function removerMarcasModeloImport(modelo: string): string {
  return modelo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/([^A-Z0-9]+)/i)
    .map((parte) => parte.toUpperCase() === "REALM" ? "REALME" : parte)
    .filter((parte) => !MARCAS_MODELO_IMPORT.has(parte.toUpperCase()) || ["REALME", "POCO"].includes(parte.toUpperCase()))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function sugerirModeloExistenteExato(
  row: Pick<ImportRow, "modelo" | "qualidade">,
  existentes: PecaExistenteImport[],
): PecaExistenteImport | null {
  const modeloNovo = row.modelo.trim();
  const qualidade = chaveQualidade(row.qualidade);
  if (!modeloNovo || !qualidade) return null;

  const codigosNota = new Set(codigosModeloImport(modeloNovo));
  const tokensNota = tokensModeloImport(modeloNovo);
  const candidatosUnicos = new Map<string, { peca: PecaExistenteImport; pontuacao: number }>();
  for (const peca of existentes) {
    const modeloExistente = peca.modelo.trim();
    if (
      chaveQualidade(peca.qualidade) !== qualidade ||
      !modeloContemIdentidadeImport(modeloExistente, modeloNovo)
    ) continue;
    const chave = `${marcasModeloImport(modeloExistente).sort().join("&")}|${tokensModeloImport(modeloExistente).join("|")}|${qualidade}`;
    const atual = candidatosUnicos.get(chave);
    const tokensPeca = tokensModeloImport(modeloExistente);
    const tokensCompartilhados = tokensPeca.filter((token) => tokensNota.includes(token)).length;
    const tokensExtras = tokensPeca.length - tokensCompartilhados;
    // Prefira o nome completo correspondente quando vários modelos compartilham o mesmo código-base.
    const fraseExata = tokensNota.some((_, inicio) =>
      tokensPeca.every((token, deslocamento) => tokensNota[inicio + deslocamento] === token),
    );
    const codigosCompartilhados = codigosModeloImport(modeloExistente)
      .filter((codigo) => codigosNota.has(codigo)).length;
    const pontuacao =
      codigosCompartilhados * 100 +
      tokensCompartilhados * 5 +
      (fraseExata ? 30 : 0) -
      tokensExtras * 5;
    const contarMarcas = (modelo: string) =>
      modelo
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter((token) => MARCAS_MODELO_IMPORT.has(token)).length;
    if (
      !atual ||
      pontuacao > atual.pontuacao ||
      (pontuacao === atual.pontuacao &&
        contarMarcas(modeloExistente) < contarMarcas(atual.peca.modelo)) ||
      (pontuacao === atual.pontuacao &&
        contarMarcas(modeloExistente) === contarMarcas(atual.peca.modelo) &&
        modeloExistente.length < atual.peca.modelo.length)
    ) {
      candidatosUnicos.set(chave, { peca, pontuacao });
    }
  }

  const candidatos = [...candidatosUnicos.values()];
  if (candidatos.length === 0) return null;
  const melhorPontuacao = Math.max(...candidatos.map((candidato) => candidato.pontuacao));
  const melhores = candidatos.filter((candidato) => candidato.pontuacao === melhorPontuacao);
  return melhores.length === 1 ? melhores[0].peca : null;
}

function contemSequenciaDeTokens(texto: string, consulta: string): boolean {
  const tokensTexto = tokensModeloImport(texto);
  const tokensConsulta = tokensModeloImport(consulta);
  if (tokensConsulta.length === 0) return false;
  return tokensTexto.some((_, inicio) =>
    tokensConsulta.every((token, deslocamento) => tokensTexto[inicio + deslocamento] === token),
  );
}

function sugerirCorrecaoImport(
  row: Pick<ImportRow, "modelo" | "qualidade">,
  existentes: PecaExistenteImport[],
): PecaExistenteImport | null {
  const modeloNovo = row.modelo.trim();
  const qualidade = row.qualidade.trim().toLowerCase();
  const chaveNova = tokensModeloImport(modeloNovo).join("");
  if (!modeloNovo || !qualidade || chaveNova.length < 3) return null;

  const candidatosUnicos = new Map<string, PecaExistenteImport>();
  for (const peca of existentes) {
    const modeloAntigo = peca.modelo.trim();
    const chaveAntiga = tokensModeloImport(modeloAntigo).join("");
    if (
      peca.qualidade.trim().toLowerCase() !== qualidade ||
      modeloAntigo.toLowerCase() === modeloNovo.toLowerCase() ||
      chaveAntiga.length < 3 ||
      !/[A-Z]/.test(chaveAntiga) ||
      !/\d/.test(chaveAntiga) ||
      !expansaoModeloImportSegura(modeloAntigo, modeloNovo)
    ) continue;
    const chave = `${modeloAntigo.toLowerCase()}|${qualidade}`;
    if (!candidatosUnicos.has(chave)) candidatosUnicos.set(chave, peca);
  }

  const candidatos = [...candidatosUnicos.values()];
  return candidatos.length === 1 ? candidatos[0] : null;
}

// Sugere o preço de venda ao CLIENTE a partir do custo (mesma regra do PecaForm).
function sugestaoPrecoCliente(custoStr: string): string {
  const c = parseFloat((custoStr ?? "").replace(",", "."));
  if (isNaN(c) || c <= 0) return "";
  const maoDeObra = c <= 90 ? 40 : 30;
  const preco = Math.round((c * 2 + maoDeObra) / 5) * 5;
  return String(preco).replace(".", ",");
}

interface ImportarNotaDialogProps {
  open: boolean;
  itensIniciais: ImportRow[];
  pecasExistentes: PecaExistenteImport[];
  pecasExistentesCarregadas: boolean;
  qualidadesPersonalizadas: QualidadesPersonalizadas;
  precosExistentes: Record<string, { cliente?: string; lojista?: string }>;
  onConfirm: (rows: ImportRow[], formaInvestimento: FormaInvest, destino: Destino, fornecedor: string) => void;
  onClose: () => void;
  onCancel: () => void;
  onDraftChange: (draft: ImportarNotaDraft) => void;
  formaInvestInicial: FormaInvest;
  destinoInicial: Destino;
  fornecedorInicial: string;
  loading: boolean;
}

function ImportarNotaDialog({ open, itensIniciais, pecasExistentes, pecasExistentesCarregadas, qualidadesPersonalizadas, precosExistentes, onConfirm, onClose, onCancel, onDraftChange, formaInvestInicial, destinoInicial, fornecedorInicial, loading }: ImportarNotaDialogProps) {
  const [rows, setRows] = useState<ImportRow[]>(itensIniciais);
  const [formaInvest, setFormaInvest] = useState<FormaInvest>(formaInvestInicial);
  // "Esse pedido chegou?" — estoque (já chegou) ou encomenda (a caminho)
  const [destino, setDestino] = useState<Destino>(destinoInicial);
  const [fornecedor, setFornecedor] = useState(fornecedorInicial);
  const totalCusto = rows.reduce((s, r) => s + parsePtBR(r.valorCusto) * (parseInt(r.quantidade) || 0), 0);

  // Nomes de modelos já cadastrados (sem repetir) para o autocomplete.
  const modelosSugeridos = [...new Set(pecasExistentes.map((p) => p.modelo.trim()).filter(Boolean))].sort();
  const qualidadesConhecidasPara = (modelo: string): string[] => {
    const match = SUGESTOES_QUALIDADE.find((item) => modelo.toLowerCase().includes(item.palavra));
    const modeloBateria = Boolean(match);
    return [...new Map(
      [
        ...(match ? match.opcoes : QUALIDADES),
        ...qualidadesPersonalizadas[modeloBateria ? "bateria" : "geral"],
        ...pecasExistentes
          .filter((peca) => modeloEhBateria(peca.modelo) === modeloBateria)
          .map((peca) => peca.qualidade.trim()),
      ]
        .map(normalizarQualidadeImportada)
        .filter(Boolean)
        .map((qualidade) => [chaveQualidade(qualidade), qualidade] as const),
    ).values(), OUTRA_QUALIDADE_VALUE];
  };
  // Chave modelo+qualidade (normalizada) do que já existe, para avisar quando vai somar no estoque.
  const pecaCorrespondenteEstoque = (r: ImportRow) =>
    pecasExistentes.find(
      (peca) =>
        (
          peca.modelo.trim().toLocaleLowerCase("pt-BR") === r.modelo.trim().toLocaleLowerCase("pt-BR") ||
          peca.id === r.expansaoCompatibilidadePecaId ||
          peca.id === r.expansaoCompatibilidadeGemeaId
        ) &&
        chaveQualidade(peca.qualidade) === chaveQualidade(r.qualidade),
    );
  const jaCadastrada = (r: ImportRow) =>
    !!r.modelo.trim() && !!r.qualidade && !!pecaCorrespondenteEstoque(r);

  // Índice da linha cujo campo "Modelo" está em foco (para mostrar as sugestões).
  // datalist não funciona no Safari do iPhone, então usamos um dropdown próprio.
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const [focusBuscaIdx, setFocusBuscaIdx] = useState<number | null>(null);
  const modeloRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const sugestoesPara = (texto: string): string[] => {
    const q = texto.toLowerCase().trim();
    if (!q) return [];
    return modelosSugeridos
      .filter((m) => m.toLowerCase().includes(q) && m.toLowerCase() !== q)
      .slice(0, 6);
  };
  const candidatosBuscaPara = (row: ImportRow): PecaExistenteImport[] => {
    const busca = row.buscaCorrecao?.trim() ?? "";
    if (!busca) return [];
    const encontrados = new Map<string, PecaExistenteImport>();
    for (const peca of pecasExistentes) {
      if (!peca.gemeaId) continue;
      if (!contemSequenciaDeTokens(peca.modelo, busca)) continue;
      const chave = `${peca.modelo.trim().toLowerCase()}|${peca.qualidade.trim().toLowerCase()}`;
      if (!encontrados.has(chave)) encontrados.set(chave, peca);
    }
    return [...encontrados.values()];
  };
  const candidatosOutraQualidadePara = (row: ImportRow): PecaExistenteImport[] => {
    if (!row.modelo.trim() || !row.qualidade.trim()) return [];
    const encontrados = new Map<string, PecaExistenteImport>();
    for (const peca of pecasExistentes) {
      if (
        chaveQualidade(peca.qualidade) === chaveQualidade(row.qualidade) ||
        !expansaoModeloImportSegura(peca.modelo, row.modelo)
      ) continue;
      const chave = `${peca.modelo.trim().toLowerCase()}|${peca.qualidade.trim().toLowerCase()}`;
      if (!encontrados.has(chave)) encontrados.set(chave, peca);
    }
    return [...encontrados.values()].slice(0, 3);
  };

  const comSugestaoCorrecao = useCallback((row: ImportRow): ImportRow => {
    const qualidadeInformada = row.qualidadeImportadaOriginal?.trim() || row.qualidade.trim();
    const qualidadeNormalizada = normalizarQualidadeImportada(qualidadeInformada);
    const modeloImportado = row.modelo;
    const qualidadeConhecida = qualidadesConhecidasPara(modeloImportado)
      .find((qualidade) => chaveQualidade(qualidade) === chaveQualidade(qualidadeNormalizada));
    const qualidadeDigitada = row.qualidadeOutraAtiva
      ? normalizarNomeQualidade(row.qualidade)
      : "";
    const linhaNormalizada = {
      ...row,
      modelo: modeloImportado,
      qualidade: row.qualidadeOutraAtiva ? qualidadeDigitada : qualidadeConhecida ?? "",
      qualidadeImportadaOriginal: row.qualidadeOutraAtiva || qualidadeConhecida
        ? undefined
        : qualidadeInformada || undefined,
    };
    // Primeiro confie no modelo revisado que aparece na linha. Use a leitura
    // original da nota somente como alternativa, para ela não criar um empate
    // contra uma correspondência exata da mesma qualidade.
    const buscarCorrespondencia = (modelo: string) => {
      const consulta = { ...linhaNormalizada, modelo };
      return (
        sugerirModeloExistenteExato(consulta, pecasExistentes) ??
        sugerirCorrecaoImport(consulta, pecasExistentes)
      );
    };
    const modeloExistente =
      buscarCorrespondencia(linhaNormalizada.modelo) ??
      (row.modeloOriginal && row.modeloOriginal.trim() !== linhaNormalizada.modelo.trim()
        ? buscarCorrespondencia(row.modeloOriginal.trim())
        : null);
    if (modeloExistente) {
      const modeloComCompatibilidade = acrescentarModelosCompativeis(
        modeloExistente.modelo,
        linhaNormalizada.modelo,
      );
      const expandiuCompatibilidade = modeloComCompatibilidade !== modeloExistente.modelo;
      const preco = precosExistentes[
        `${modeloExistente.modelo.toLowerCase().trim()}|${modeloExistente.qualidade}`
      ];
      return {
        ...linhaNormalizada,
        modelo: modeloComCompatibilidade,
        qualidade: modeloExistente.qualidade,
        expansaoCompatibilidadePecaId: expandiuCompatibilidade ? modeloExistente.id : undefined,
        expansaoCompatibilidadeGemeaId: expandiuCompatibilidade ? modeloExistente.gemeaId : undefined,
        modeloCompatibilidadeBase: expandiuCompatibilidade ? modeloExistente.modelo : undefined,
        valorCliente: preco?.cliente || linhaNormalizada.valorCliente.trim() || "",
        valorLojista: preco?.lojista || linhaNormalizada.valorLojista.trim() || "",
        correcaoPecaId: undefined,
        correcaoGemeaId: undefined,
        correcaoModeloAntigo: undefined,
        aplicarCorrecao: undefined,
        correcaoManual: false,
        vinculoAutoProcessado: true,
      };
    }

    const modeloSemMarca = removerMarcasModeloImport(linhaNormalizada.modelo);
    return {
      ...linhaNormalizada,
      modelo: modeloSemMarca || linhaNormalizada.modelo,
      correcaoPecaId: undefined,
      correcaoGemeaId: undefined,
      correcaoModeloAntigo: undefined,
      aplicarCorrecao: undefined,
      correcaoManual: false,
      vinculoAutoProcessado: true,
    };
  }, [pecasExistentes, precosExistentes, qualidadesPersonalizadas]);

  // Reinicializa somente na abertura; a associação automática aguarda os dois estoques.
  const abriuRef = useRef(false);
  useEffect(() => {
    if (!open) {
      abriuRef.current = false;
      return;
    }
    if (abriuRef.current) return;
    abriuRef.current = true;
    setRows(itensIniciais.map((row) => ({
      ...row,
      vinculoAutoProcessado: false,
      vinculoEditadoPeloUsuario: false,
    })));
    setFormaInvest(formaInvestInicial);
    setDestino(destinoInicial);
    setFornecedor(fornecedorInicial);
  }, [open]);

  useEffect(() => {
    if (!open || !pecasExistentesCarregadas) return;
    setRows((atuais) =>
      atuais.map((row) => {
        if (row.vinculoAutoProcessado || row.vinculoEditadoPeloUsuario) return row;
        return {
          ...comSugestaoCorrecao(row),
          vinculoAutoProcessado: true,
        };
      }),
    );
  }, [open, pecasExistentesCarregadas, comSugestaoCorrecao]);

  const update = (i: number, patch: Partial<ImportRow>) => {
    setRows((cur) => cur.map((r, idx) => (idx === i
      ? {
          ...r,
          ...patch,
          ...(patch.buscaCorrecao !== undefined ? { vinculoEditadoPeloUsuario: true } : {}),
        }
      : r)));
  };
  // Igual ao update, mas ao mudar modelo/qualidade puxa o último preço do sistema (se a peça já existir).
  const updateComPreco = (i: number, patch: Partial<ImportRow>) => {
    setRows((cur) =>
      cur.map((r, idx) => {
        if (idx !== i) return r;
        // Preserve a escolha manual do estoque mesmo quando o nome da nota
        // não se parece com o nome salvo.
        const dadosAtualizados = {
          ...r,
          ...patch,
          ...((patch.modelo !== undefined || patch.qualidade !== undefined)
            ? {
                expansaoCompatibilidadePecaId: undefined,
                expansaoCompatibilidadeGemeaId: undefined,
                modeloCompatibilidadeBase: undefined,
              }
            : {}),
          ...((patch.modelo !== undefined || patch.qualidade !== undefined)
            ? { vinculoEditadoPeloUsuario: true }
            : {}),
          ...(patch.qualidade !== undefined && patch.qualidade !== r.qualidade
            ? { qualidadeImportadaOriginal: undefined }
            : {}),
        };
        const next = r.correcaoManual && r.correcaoPecaId
          ? dadosAtualizados
          : patch.modelo !== undefined || patch.qualidade !== undefined
            ? {
                ...dadosAtualizados,
                correcaoPecaId: undefined,
                correcaoGemeaId: undefined,
                correcaoModeloAntigo: undefined,
                aplicarCorrecao: undefined,
                correcaoManual: false,
              }
            : comSugestaoCorrecao(dadosAtualizados);
        next.vinculoAutoProcessado = true;
        const pecaSelecionada = pecasExistentes.find((peca) => peca.id === next.correcaoPecaId);
        if (
          next.aplicarCorrecao &&
          pecaSelecionada &&
          chaveQualidade(pecaSelecionada.qualidade) !== chaveQualidade(next.qualidade)
        ) {
          next.aplicarCorrecao = false;
        }
        const pe = precosExistentes[`${next.modelo.toLowerCase().trim()}|${next.qualidade}`];
        if (pe?.cliente) next.valorCliente = pe.cliente;
        if (pe?.lojista) next.valorLojista = pe.lojista;
        return next;
      }),
    );
  };
  const selecionarCorrecaoManual = (i: number, peca: PecaExistenteImport) => {
    if (!peca.gemeaId) return;
    setRows((cur) =>
      cur.map((r, idx) => {
        if (idx !== i) return r;
        const preco = precosExistentes[`${peca.modelo.toLowerCase().trim()}|${peca.qualidade}`];
        const mesmaQualidade = chaveQualidade(peca.qualidade) === chaveQualidade(r.qualidade);
        const mesmaPeca = mesmaQualidade && mesmoModeloImport(peca.modelo, r.modelo);
        const precoAplicavel = mesmaQualidade ? preco : undefined;
        return {
          ...r,
          modelo: mesmaPeca ? peca.modelo : r.modelo,
          correcaoPecaId: peca.id,
          correcaoGemeaId: peca.gemeaId,
          correcaoModeloAntigo: peca.modelo,
          aplicarCorrecao: false,
          correcaoManual: true,
          expansaoCompatibilidadePecaId: undefined,
          expansaoCompatibilidadeGemeaId: undefined,
          modeloCompatibilidadeBase: undefined,
          vinculoAutoProcessado: true,
          vinculoEditadoPeloUsuario: true,
          buscaCorrecao: peca.modelo,
          valorCliente: precoAplicavel?.cliente || r.valorCliente.trim() || "",
          valorLojista: precoAplicavel?.lojista || r.valorLojista.trim() || "",
        };
      }),
    );
    setFocusBuscaIdx(null);
  };
  const remove = (i: number) => setRows((cur) => cur.filter((_, idx) => idx !== i));

  const rowValida = (r: ImportRow) =>
    r.modelo.trim() && r.qualidade.trim() && r.valorCliente.trim() && r.valorLojista.trim() && (parseInt(r.quantidade) || 0) >= 1;
  const todasValidas = rows.length > 0 && rows.every(rowValida);
  const faltando = rows.filter((r) => !rowValida(r)).length;

  return (
    <Dialog open={open} onOpenChange={(o) => {
      if (!o && !loading) {
        onDraftChange({ rows, formaInvest, destino, fornecedor });
        onClose();
      }
    }}>
      <DialogContent className="max-w-lg p-0 overflow-hidden flex flex-col max-h-[92vh]">
        <div className="bg-gradient-to-br from-emerald-600 to-teal-700 text-white px-5 py-4 shrink-0">
          <DialogHeader>
            <DialogTitle className="text-white flex items-center gap-2">
              <Package className="w-5 h-5" />
              Conferir peças da nota
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-emerald-100 mt-1">
            Li a nota do fornecedor. Confira cada peça, ajuste a qualidade e os preços, depois cadastre tudo de uma vez.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {rows.length === 0 && (
            <div className="text-center py-10 text-muted-foreground text-sm">
              Nenhuma peça para cadastrar.
            </div>
          )}
          {rows.map((r, i) => {
            const qualidadesAtivas = qualidadesConhecidasPara(r.modelo);
            const qualidadeSelecionada = r.qualidadeOutraAtiva
              ? OUTRA_QUALIDADE_VALUE
              : qualidadesAtivas.find((q) => chaveQualidade(q) === chaveQualidade(r.qualidade)) ?? "";
            const sugCliente = sugestaoPrecoCliente(r.valorCusto);
            const sugLojista = sugestaoPrecoLojista(r.valorCusto);
            const pecaCorrecaoSelecionada = pecasExistentes.find((peca) => peca.id === r.correcaoPecaId);
            const pecaEstoqueEncontrada = pecaCorrespondenteEstoque(r);
            const correspondenciaMesmaQualidade = pecasExistentes.find(
              (peca) =>
                chaveQualidade(peca.qualidade) === chaveQualidade(r.qualidade) &&
                modeloContemIdentidadeImport(peca.modelo, r.modelo),
            );
            const qualidadeCorrecaoCompativel = Boolean(
              pecaCorrecaoSelecionada &&
              chaveQualidade(pecaCorrecaoSelecionada.qualidade) === chaveQualidade(r.qualidade),
            );
            const mesmaPecaSelecionada = Boolean(
              pecaCorrecaoSelecionada &&
              qualidadeCorrecaoCompativel &&
              mesmoModeloImport(pecaCorrecaoSelecionada.modelo, r.modelo),
            );
            const candidatosOutraQualidade =
              !r.correcaoPecaId && !pecaEstoqueEncontrada && !correspondenciaMesmaQualidade
                ? candidatosOutraQualidadePara(r)
                : [];
            return (
              <div key={i} className={`rounded-xl border p-3 space-y-2.5 ${rowValida(r) ? "bg-white" : "bg-amber-50/50 border-amber-300"}`}>
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0 relative">
                    <label className="text-[10px] font-medium text-muted-foreground uppercase mb-1 block">Modelo / Peça</label>
                    <Input
                       ref={(el) => { modeloRefs.current[i] = el; }}
                      value={r.modelo}
                      onChange={(e) => updateComPreco(i, { modelo: e.target.value })}
                      data-testid={`input-modelo-importado-${i}`}
                      onFocus={() => {
                        setFocusIdx(i);
                        // Preserve the name while the user edits it, even if stock lookup finishes late.
                        update(i, { vinculoEditadoPeloUsuario: true });
                      }}
                      onBlur={() => setTimeout(() => setFocusIdx((c) => (c === i ? null : c)), 150)}
                      autoComplete="off"
                      className="h-9"
                    />
                    {focusIdx === i && sugestoesPara(r.modelo).length > 0 && (
                      <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-white border rounded-lg shadow-lg overflow-hidden max-h-56 overflow-y-auto">
                        <div className="px-3 py-1.5 text-[10px] uppercase text-muted-foreground bg-muted/40">Já cadastrados</div>
                        {sugestoesPara(r.modelo).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onPointerDown={(e) => { e.preventDefault(); updateComPreco(i, { modelo: m }); setFocusIdx(null); }}
                            className="block w-full text-left px-3 py-2.5 text-sm hover:bg-emerald-50 active:bg-emerald-100 border-b last:border-b-0"
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="mt-2">
                      <label className="text-[10px] font-medium text-violet-700 uppercase mb-1 block">
                        Selecionar ou alterar peça no estoque (opcional)
                      </label>
                      <Input
                        value={
                          r.buscaCorrecao?.trim()
                            ? r.buscaCorrecao
                            : (r.correcaoManual ? pecaCorrecaoSelecionada?.modelo : pecaEstoqueEncontrada?.modelo) ?? ""
                        }
                        onChange={(e) => update(i, { buscaCorrecao: e.target.value })}
                        onFocus={() => setFocusBuscaIdx(i)}
                        onBlur={() => setTimeout(() => setFocusBuscaIdx((c) => (c === i ? null : c)), 300)}
                        autoComplete="off"
                        placeholder="Digite parte do modelo, ex.: Note 60"
                        className="h-8 border-violet-200 focus-visible:ring-violet-400"
                      />
                      <p className="mt-1 text-[10px] text-violet-700">
                        {!pecasExistentesCarregadas
                          ? "Consultando as peças dos estoques Cliente e Lojista..."
                          : !r.qualidade.trim()
                            ? "Escolha uma qualidade cadastrada para procurar a peça com segurança."
                            : pecaEstoqueEncontrada && !r.correcaoManual
                              ? "Peça detectada automaticamente. Você pode pesquisar e escolher outra peça."
                              : correspondenciaMesmaQualidade
                                ? `Encontrei ${correspondenciaMesmaQualidade.modelo} com a qualidade ${r.qualidade}. Confira a correspondência e os preços.`
                              : candidatosOutraQualidade.length > 0
                                ? `Encontrei ${candidatosOutraQualidade[0].modelo} no estoque, mas a qualidade é ${candidatosOutraQualidade[0].qualidade}. Confira antes de vincular.`
                              : "Não encontrei uma correspondência segura por modelo e qualidade. Se for a mesma peça, busque o nome antigo aqui."}
                      </p>
                      {focusBuscaIdx === i && candidatosBuscaPara(r).length > 0 && (
                        <div className="relative z-50 mt-1 bg-white border border-violet-200 rounded-lg shadow-lg overflow-x-hidden max-h-56 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch]">
                          <div className="px-3 py-1.5 text-[10px] uppercase text-violet-700 bg-violet-50">
                            Toque para associar à peça cadastrada
                          </div>
                          {candidatosBuscaPara(r).map((peca) => (
                            <button
                              key={`${peca.id}-${peca.gemeaId}`}
                              type="button"
                              onClick={() => selecionarCorrecaoManual(i, peca)}
                              className="block w-full text-left px-3 py-2.5 text-sm hover:bg-violet-50 active:bg-violet-100 border-b last:border-b-0"
                            >
                              <span className="font-medium">{peca.modelo}</span>
                              <span className="block text-[10px] text-muted-foreground">estoque Cliente + Lojista · {peca.qualidade}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {focusBuscaIdx === i && (r.buscaCorrecao?.trim().length ?? 0) >= 2 && candidatosBuscaPara(r).length === 0 && (
                        <div className="relative z-50 mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                          Nenhuma peça encontrada no estoque com esse modelo.
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="w-20 shrink-0">
                    <label className="text-[10px] font-medium text-muted-foreground uppercase mb-1 block">Qtd.</label>
                    <Input type="number" min={1} value={r.quantidade} onChange={(e) => update(i, { quantidade: e.target.value })} className="h-9" />
                  </div>
                  <button
                    type="button"
                    onClick={() => remove(i)}
                    className="shrink-0 mt-5 flex items-center justify-center gap-1 h-9 px-2.5 rounded-lg bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 active:scale-95 transition text-xs font-medium"
                    title="Excluir esta peça da lista"
                    aria-label="Excluir esta peça da lista"
                  >
                    <Trash2 className="w-4 h-4" />
                    Excluir
                  </button>
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase mb-1 block">Qualidade</label>
                  <Select
                    value={qualidadeSelecionada}
                    onValueChange={(v) => {
                      if (v === OUTRA_QUALIDADE_VALUE) {
                        update(i, {
                          qualidade: "",
                          qualidadeOutraAtiva: true,
                          qualidadeImportadaOriginal: undefined,
                        });
                        return;
                      }
                      updateComPreco(i, {
                        qualidade: v,
                        qualidadeOutraAtiva: false,
                        qualidadeImportadaOriginal: undefined,
                      });
                    }}
                  >
                    <SelectTrigger className="h-9"><SelectValue placeholder="Escolha a qualidade" /></SelectTrigger>
                    <SelectContent className="max-h-48 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch]">
                      {qualidadesAtivas.map((q) => (
                        <SelectItem key={chaveQualidade(q)} value={q}>
                          {q === OUTRA_QUALIDADE_VALUE
                            ? "OUTRA"
                            : QUALIDADES.some((padrao) => chaveQualidade(padrao) === chaveQualidade(q))
                            ? q.toLocaleUpperCase("pt-BR")
                            : q}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {r.qualidadeOutraAtiva && (
                    <Input
                      className="mt-2"
                      placeholder="Digite o nome da nova qualidade"
                      value={r.qualidade}
                      onChange={(e) => updateComPreco(i, {
                        qualidade: normalizarNomeQualidade(e.target.value),
                        qualidadeOutraAtiva: true,
                        qualidadeImportadaOriginal: undefined,
                      })}
                      autoComplete="off"
                    />
                  )}
                  {r.qualidadeImportadaOriginal && !r.qualidade && !r.qualidadeOutraAtiva && (
                    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                      A nota informa “{r.qualidadeImportadaOriginal}”, mas essa qualidade não está salva. Escolha uma existente ou selecione OUTRA para cadastrar uma nova.
                    </div>
                  )}
                </div>
                {candidatosOutraQualidade.length > 0 && (
                  <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-2 text-[11px] text-amber-900 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                    <span>
                      Encontrei nome parecido no estoque, mas com outra qualidade:
                      {" "}
                      <b>{candidatosOutraQualidade[0].modelo}</b>
                      {" "}({candidatosOutraQualidade[0].qualidade}).
                      {" "}A nota está como <b>{r.qualidade}</b>; por segurança, a correção não mistura qualidades.
                      {" "}Se for a mesma peça, ajuste a qualidade acima. Caso contrário, mantenha separadas.
                    </span>
                  </div>
                )}
                {jaCadastrada(r) && !r.correcaoManual && (
                  <div className="rounded-lg bg-green-50 border border-green-200 px-2.5 py-2 text-[11px] text-green-800 space-y-2">
                    <div className="flex items-start gap-1.5">
                      <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        Peça selecionada automaticamente: <b>{pecaEstoqueEncontrada?.modelo ?? r.modelo}</b> ·{" "}
                        <b>{pecaEstoqueEncontrada?.qualidade ?? r.qualidade}</b>.
                        {r.modeloCompatibilidadeBase ? (
                          <>
                            {" "}Ao confirmar, o nome existente será atualizado para <b>{r.modelo}</b> nos setores Cliente e Lojista.
                            {" "}A quantidade será somada ao mesmo estoque, sem criar cópia.
                          </>
                        ) : (
                          <>
                            {" "}Ao cadastrar, vai <b>somar {r.quantidade || 0} no estoque</b> dela, sem criar cópia.
                          </>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ml-5 text-left text-[11px] font-semibold text-violet-700 underline underline-offset-2 hover:text-violet-900"
                      onClick={() => {
                        update(i, { modoNomeCompleto: true });
                        requestAnimationFrame(() => modeloRefs.current[i]?.focus());
                      }}
                    >
                      <Pencil className="inline-block w-3 h-3 mr-1" />
                      Quero atualizar para o nome completo
                    </button>
                    {r.modoNomeCompleto && (
                      <p className="ml-5 text-[10px] text-green-700">
                        Para corrigir um nome antigo diferente, pesquise a peça no campo “Encontrar peça no estoque” e selecione-a.
                      </p>
                    )}
                  </div>
                )}
                {r.correcaoPecaId && r.correcaoModeloAntigo && (
                  <div className={`rounded-lg border px-3 py-2.5 space-y-2 ${
                    !qualidadeCorrecaoCompativel
                      ? "bg-amber-50 border-amber-300 text-amber-900"
                      : mesmaPecaSelecionada
                        ? "bg-emerald-50 border-emerald-300 text-emerald-900"
                      : r.aplicarCorrecao
                        ? "bg-violet-50 border-violet-300 text-violet-900"
                        : "bg-slate-50 border-slate-200 text-slate-700"
                  }`}>
                    <div className="flex items-start gap-2">
                      <Sparkles className="w-4 h-4 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold">
                          {r.correcaoManual ? "Peça escolhida por você" : "Possível peça já cadastrada"}
                        </p>
                        <p className="text-[11px] mt-1 break-words">
                          <span className="line-through opacity-70">{r.correcaoModeloAntigo}</span>
                          <span className="mx-1.5">→</span>
                          <b>{r.modelo}</b>
                        </p>
                        <p className="text-[10px] mt-1 opacity-75">
                          {!pecaCorrecaoSelecionada
                            ? "Essa peça não está mais disponível. Pesquise e selecione novamente."
                            : !qualidadeCorrecaoCompativel
                            ? `A qualidade do estoque é ${pecaCorrecaoSelecionada.qualidade}. Para corrigir, escolha essa mesma qualidade na linha da nota.`
                            : mesmaPecaSelecionada
                              ? "Essa peça já existe com o mesmo modelo e qualidade. A quantidade será somada ao estoque atual; nenhuma peça duplicada será criada."
                            : r.aplicarCorrecao
                            ? "Confirmado: o nome antigo será substituído pelo nome da nota nos estoques Cliente e Lojista, e a quantidade da nota será somada."
                            : "Você decide se é a mesma peça. Corrigir troca o nome antigo pelo nome da nota; manter separadas preserva os dois nomes."}
                        </p>
                      </div>
                    </div>
                    {!mesmaPecaSelecionada && <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={r.aplicarCorrecao && qualidadeCorrecaoCompativel ? "default" : "outline"}
                        className={r.aplicarCorrecao && qualidadeCorrecaoCompativel ? "h-8 bg-violet-600 hover:bg-violet-700" : "h-8"}
                        disabled={!qualidadeCorrecaoCompativel}
                        onClick={() => update(i, { aplicarCorrecao: true })}
                      >
                        <Check className="w-3.5 h-3.5 mr-1" /> Corrigir antiga
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={!r.aplicarCorrecao ? "default" : "outline"}
                        className="h-8"
                        onClick={() => update(i, { aplicarCorrecao: false })}
                      >
                        Manter separadas
                      </Button>
                    </div>}
                  </div>
                )}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-[10px] font-medium text-muted-foreground uppercase mb-1 block">Custo</label>
                    <Input
                      placeholder="—"
                      value={r.valorCusto}
                      onChange={(e) => update(i, { valorCusto: e.target.value })}
                      className="h-9"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium text-green-700 uppercase mb-1 block">Cliente</label>
                    <Input
                      placeholder="0,00"
                      value={r.valorCliente}
                      onChange={(e) => update(i, { valorCliente: e.target.value })}
                      className="h-9"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium text-blue-700 uppercase mb-1 block">Lojista</label>
                    <Input
                      placeholder="0,00"
                      value={r.valorLojista}
                      onChange={(e) => update(i, { valorLojista: e.target.value })}
                      className="h-9"
                    />
                  </div>
                </div>
                {(sugCliente || sugLojista) && (
                  <button
                    type="button"
                    onClick={() => update(i, {
                      valorCliente: r.valorCliente.trim() || sugCliente,
                      valorLojista: r.valorLojista.trim() || sugLojista,
                    })}
                    className="text-[11px] text-emerald-700 hover:text-emerald-900 underline"
                  >
                    💡 Sugerir preços pelo custo{sugCliente ? ` (cliente R$ ${sugCliente}` : ""}{sugLojista ? `${sugCliente ? " · " : " ("}lojista R$ ${sugLojista})` : sugCliente ? ")" : ""}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="border-t p-4 space-y-2 shrink-0 bg-white">
          <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Esse pedido chegou?</label>
              <DestinoToggle value={destino} onChange={setDestino} />
            </div>
            {destino === "encomenda" && (
              <div className="space-y-2 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                <p className="text-[11px] text-amber-700 font-medium">🚚 Vai pra aba A Caminho. A saída será lançada no caixa quando você confirmar a chegada.</p>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Fornecedor</label>
                  <FornecedorSelect value={fornecedor} onChange={setFornecedor} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground block mb-1">Vou pagar em</label>
                  <InvestimentoToggle value={formaInvest} onChange={setFormaInvest} />
                </div>
              </div>
            )}
          {totalCusto > 0 && destino === "estoque" && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between text-sm">
                <span className="text-red-700 font-medium">Investimento (vai pra saída)</span>
                <span className="font-bold text-red-700">{totalCusto.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</span>
              </div>
              <label className="text-[11px] font-medium text-muted-foreground block">Paguei em</label>
              <InvestimentoToggle value={formaInvest} onChange={setFormaInvest} />
            </div>
          )}
          {!todasValidas && rows.length > 0 && (
            <p className="text-xs text-amber-700 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              {faltando} {faltando === 1 ? "peça precisa" : "peças precisam"} de qualidade e os dois preços.
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={onCancel} disabled={loading}>
              <X className="w-4 h-4 mr-1" /> Cancelar
            </Button>
            <Button
              className="flex-1 bg-emerald-600 hover:bg-emerald-700"
              onClick={() => onConfirm(rows, formaInvest, destino, fornecedor)}
              /* encomenda exige fornecedor */
              disabled={!todasValidas || loading || (destino === "encomenda" && !fornecedor.trim())}
            >
              <Check className="w-4 h-4 mr-1" />
              {loading ? "Cadastrando..." : destino === "encomenda" ? `Criar encomenda (${rows.length})` : `Cadastrar ${rows.length} ${rows.length === 1 ? "peça" : "peças"}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main Modal ───────────────────────────────────────────────────────────────

interface CatalogoModalProps {
  open: boolean;
  onClose: () => void;
  setor: "cliente" | "lojista";
  initialTab?: "pecas" | "garantias" | "historico" | "receber" | "encomendas" | "espera" | "devolucoes" | "pedidos";
  soloTab?: boolean;
  sharedImportId?: string | null;
  sharedImportPending?: boolean;
  sharedImportError?: string | null;
  onSharedImportPendingCancel?: () => void;
  onSharedImportConsumed?: () => void;
}

export function CatalogoModal({ open, onClose, setor, initialTab, soloTab, sharedImportId, sharedImportPending, sharedImportError, onSharedImportPendingCancel, onSharedImportConsumed }: CatalogoModalProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [aba, setAba] = useState<"pecas" | "garantias" | "historico" | "receber" | "encomendas" | "espera" | "devolucoes" | "pedidos">(initialTab ?? "pecas");
  useEffect(() => { if (open && initialTab) setAba(initialTab); }, [open, initialTab]);
  useEffect(() => {
    if (!open) {
      setSearch("");
      setShowAdd(false);
      setEditingId(null);
      setDeletingId(null);
      setExpandedId(null);
      setPreviewData(null);
      setVenderDialogPeca(null);
      setDevolverDialogPeca(null);
      setAddItemContaId(null);
      setItemDescricao("");
      setItemValor("");
      setItemJuro("");
      setItemForma("fiado");
      setItemPecaSel(null);
      setMistoSplits([]);
      setMistoForma("dinheiro");
      setMistoValor("");
      setPagamentoMisto(false);
      setPagamentoMistoSplits([]);
      setPagamentoMistoForma("dinheiro");
      setPagamentoMistoValor("");
      setShowNovoServico(false);
      setServNome("");
      setServDescricao("");
      setServValor("");
      setServJuro("");
    }
  }, [open]);
  const [venderDialogPeca, setVenderDialogPeca] = useState<Peca | null>(null);
  const [temDesconto, setTemDesconto] = useState(false);
  const [valorDesconto, setValorDesconto] = useState("");
  const [fiadoNome, setFiadoNome] = useState("");
  const [fiadoTipo, setFiadoTipo] = useState<"cliente" | "lojista">("cliente");
  const [fiadoStep, setFiadoStep] = useState<"choose" | "fiado" | "parcial" | "cartao" | "credito" | "avista" | "misto" | "uso_proprio">("choose");
  const [fiadoVoltarStep, setFiadoVoltarStep] = useState<"choose" | "parcial">("choose");
  const [parcialValorPago, setParcialValorPago] = useState("");
  const [parcialQuitacaoComDesconto, setParcialQuitacaoComDesconto] = useState(false);
  const [parcialDataPrevista, setParcialDataPrevista] = useState("");
  const [parcialMisto, setParcialMisto] = useState(false);
  const [parcialForma, setParcialForma] = useState<string>("dinheiro");
  const [parcialSplits, setParcialSplits] = useState<Array<{ forma: string; valor: string }>>([]);
  const [parcialSplitForma, setParcialSplitForma] = useState<string>("dinheiro");
  const [parcialSplitValor, setParcialSplitValor] = useState("");
  const venderDialogScrollRef = useRef<HTMLDivElement>(null);
  const [mistoSplits, setMistoSplits] = useState<Array<{ forma: string; valor: string }>>([]);
  const [mistoForma, setMistoForma] = useState<string>("dinheiro");
  const [mistoValor, setMistoValor] = useState<string>("");
  const [pagandoContaId, setPagandoContaId] = useState<number | null>(null);
  const [pagamentoValor, setPagamentoValor] = useState("");
  const [pagamentoForma, setPagamentoForma] = useState<FormaPagamento>("dinheiro");
  const [pagamentoMisto, setPagamentoMisto] = useState(false);
  const [pagamentoMistoSplits, setPagamentoMistoSplits] = useState<Array<{ forma: string; valor: string }>>([]);
  const [pagamentoMistoForma, setPagamentoMistoForma] = useState<string>("dinheiro");
  const [pagamentoMistoValor, setPagamentoMistoValor] = useState("");
  const [expandedContaId, setExpandedContaId] = useState<number | null>(null);
  const [deletingContaId, setDeletingContaId] = useState<number | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<number | null>(null);
  const [returningItemId, setReturningItemId] = useState<number | null>(null);
  const [deletingPagamentoId, setDeletingPagamentoId] = useState<number | null>(null);
  const [periodo, setPeriodo] = useState<"dia" | "semana" | "mes">("dia");
  // Adicionar serviço/item a uma conta existente
  const [addItemContaId, setAddItemContaId] = useState<number | null>(null);
  const [itemDescricao, setItemDescricao] = useState("");
  const [itemValor, setItemValor] = useState("");
  const [itemJuro, setItemJuro] = useState("");

  useEffect(() => {
    if (!venderDialogPeca || fiadoStep !== "parcial") return;
    const resetScroll = () => {
      if (venderDialogScrollRef.current) venderDialogScrollRef.current.scrollTop = 0;
    };
    resetScroll();
    const frame = requestAnimationFrame(resetScroll);
    const timer = window.setTimeout(resetScroll, 150);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [venderDialogPeca, fiadoStep]);
  const [itemForma, setItemForma] = useState<string>("fiado");
  const [itemData, setItemData] = useState("");
  const [itemPecaSel, setItemPecaSel] = useState<Peca | null>(null);
  // Novo serviço fiado (cria/reusa conta)
  const [showNovoServico, setShowNovoServico] = useState(false);
  const [servNome, setServNome] = useState("");
  const [servTipo, setServTipo] = useState<"cliente" | "lojista">("cliente");
  const [servDescricao, setServDescricao] = useState("");
  const [servValor, setServValor] = useState("");
  const [servJuro, setServJuro] = useState("");
  const [servData, setServData] = useState("");
    // Peça do estoque vinculada ao novo serviço fiado (dá baixa ao lançar)
    const [servPecaSel, setServPecaSel] = useState<Peca | null>(null);

  // Peças state
  const [search, setSearch] = useState("");
  const [showZeroStock, setShowZeroStock] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [sharingPeca, setSharingPeca] = useState<Peca | null>(null);
  const [shareDate, setShareDate] = useState("");
  const [sharePreview, setSharePreview] = useState<{ url: string; file: File; modelo: string } | null>(null);
  const [generatingShare, setGeneratingShare] = useState(false);
  const shareRef = useRef<HTMLDivElement>(null);
  const html2canvasRef = useRef<typeof import("html2canvas").default | null>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);

  // Revoga o object URL do preview anterior quando troca ou desmonta (evita leak).
  useEffect(() => {
    return () => { if (sharePreview) URL.revokeObjectURL(sharePreview.url); };
  }, [sharePreview]);

  // Pré-carrega html2canvas e a imagem de fundo assim que o modal abre,
  // para que o clique em "compartilhar" não perca o gesto do usuário (iOS).
  useEffect(() => {
    if (!open) return;
    import("html2canvas").then((m) => { html2canvasRef.current = m.default; });
    if (setor === "cliente" && !bgImgRef.current) {
      const img = new Image();
      img.src = `${BASE}/share-bg-cliente.png`;
      bgImgRef.current = img;
    }
  }, [open, setor]);

  // Garantias state
  const [showGarantiaForm, setShowGarantiaForm] = useState(false);
  const [deletingGarantiaId, setDeletingGarantiaId] = useState<number | null>(null);
  const [garantiaDialogPeca, setGarantiaDialogPeca] = useState<Peca | null>(null);
  const [garantiaMotivo, setGarantiaMotivo] = useState("");
  const [garantiaLojista, setGarantiaLojista] = useState("");
  const [garantiaOutros, setGarantiaOutros] = useState(false);
  const [garantiaTrocadoId, setGarantiaTrocadoId] = useState<number | null>(null);

  // ── Queries ──────────────────────────────────────────────────────────────────
  const { data: pecas = [], isLoading: pecasLoading } = useQuery<Peca[]>({
    queryKey: ["pecas", setor, search],
    queryFn: () => {
      const params = new URLSearchParams({ setor });
      if (search) params.set("search", search);
      return apiFetch(`/api/pecas?${params}`);
    },
    enabled: open,
  });

  // Lista completa do setor (sem filtro de busca) para calcular totais
  const { data: pecasTodas = [] } = useQuery<Peca[]>({
    queryKey: ["pecas", setor, ""],
    queryFn: () => apiFetch(`/api/pecas?setor=${setor}`),
    enabled: open,
  });

  // Peças dos DOIS setores, para saber o preço atual (cliente + lojista) de cada modelo já cadastrado.
  const {
    data: pecasClienteAll = [],
    isSuccess: pecasClienteCarregadas,
    isFetching: pecasClienteCarregando,
  } = useQuery<Peca[]>({
    queryKey: ["pecas", "cliente", ""],
    queryFn: () => apiFetch(`/api/pecas?setor=cliente`),
    enabled: open,
  });
  const {
    data: pecasLojistaAll = [],
    isSuccess: pecasLojistaCarregadas,
    isFetching: pecasLojistaCarregando,
  } = useQuery<Peca[]>({
    queryKey: ["pecas", "lojista", ""],
    queryFn: () => apiFetch(`/api/pecas?setor=lojista`),
    enabled: open,
  });

  // Preço atual de cada peça já cadastrada (por modelo+qualidade), p/ pré-preencher na importação.
  // Se houver linhas duplicadas do mesmo modelo/qualidade, usa o MAIS RECENTE (maior id) = último preço salvo.
  const precosExistentes: Record<string, { cliente?: string; lojista?: string }> = {};
  const idCliente: Record<string, number> = {};
  const idLojista: Record<string, number> = {};
  for (const p of pecasClienteAll) {
    const k = `${p.modelo.toLowerCase().trim()}|${p.qualidade}`;
    if (idCliente[k] === undefined || p.id > idCliente[k]) {
      (precosExistentes[k] ??= {}).cliente = p.valor;
      idCliente[k] = p.id;
    }
  }
  for (const p of pecasLojistaAll) {
    const k = `${p.modelo.toLowerCase().trim()}|${p.qualidade}`;
    if (idLojista[k] === undefined || p.id > idLojista[k]) {
      (precosExistentes[k] ??= {}).lojista = p.valor;
      idLojista[k] = p.id;
    }
  }

  const totaisEstoque = pecasTodas.reduce(
    (acc, p) => {
      const custo = parseFloat((p.valorCusto ?? "").replace(",", "."));
      const venda = parseFloat((p.valor ?? "").replace(",", "."));
      const qtd = p.quantidade || 0;
      if (!isNaN(custo)) acc.custo += custo * qtd;
      if (!isNaN(venda)) acc.venda += venda * qtd;
      return acc;
    },
    { custo: 0, venda: 0 },
  );
  const fmtBRL = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  const { data: garantias = [], isLoading: garantiasLoading } = useQuery<GarantiaPeca[]>({
    queryKey: ["garantias-peca"],
    queryFn: () => apiFetch("/api/garantias-peca"),
    enabled: open,
  });

  interface Devolucao { id: number; pecaId: number | null; modelo: string; qualidade: string; valor: string | null; valorCusto: string | null; fornecedor: string; createdAt: string; }
  const { data: devolucoes = [], isLoading: devolucoesLoading } = useQuery<Devolucao[]>({
    queryKey: ["devolucoes"],
    queryFn: () => apiFetch("/api/devolucoes"),
    enabled: open,
  });
  const [deletingDevolucaoId, setDeletingDevolucaoId] = useState<number | null>(null);
  const deleteDevolucaoMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/devolucoes/${id}`, { method: "DELETE" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["devolucoes"] }); setDeletingDevolucaoId(null); toast({ title: "Registro removido" }); },
    onError: () => toast({ title: "Erro ao remover", variant: "destructive" }),
  });

  const { data: vendasData, isLoading: vendasLoading } = useQuery<VendasResumo>({
    queryKey: ["vendas", periodo],
    queryFn: () => apiFetch(`/api/vendas?periodo=${periodo}`),
    enabled: open && aba === "historico",
    refetchInterval: aba === "historico" ? 30000 : false,
  });

  const invalidatePecas = () => {
      qc.invalidateQueries({ queryKey: ["pecas"] });
      qc.invalidateQueries({ queryKey: ["caixa-pecas"] });
    };
  const invalidateVendas = () => qc.invalidateQueries({ queryKey: ["vendas"] });
  const [deletingVendaId, setDeletingVendaId] = useState<number | null>(null);
  const deleteVendaMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/vendas/${id}`, { method: "DELETE" }),
    onSuccess: () => { invalidateVendas(); invalidatePecas(); invalidateCaixa(); setDeletingVendaId(null); toast({ title: "Registro apagado" }); },
    onError: () => toast({ title: "Erro ao apagar venda", variant: "destructive" }),
  });
  const invalidateGarantias = () => qc.invalidateQueries({ queryKey: ["garantias-peca"] });

  // ── Importar nota do fornecedor ───────────────────────────────────────────────
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importReading, setImportReading] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importRows, setImportRows] = useState<ImportRow[]>([]);
  const [importFormaInvest, setImportFormaInvest] = useState<FormaInvest>("dinheiro");
  const [importDestino, setImportDestino] = useState<Destino>("estoque");
  const [importFornecedor, setImportFornecedor] = useState("");
  const [importSaving, setImportSaving] = useState(false);
  const [qualidadesPersonalizadas, setQualidadesPersonalizadas] = useState<QualidadesPersonalizadas>(lerQualidadesPersonalizadas);
  const registrarQualidadePersonalizada = (item: { modelo: string; qualidade: string }) => {
    setQualidadesPersonalizadas((atuais) => mesclarQualidadesPersonalizadas(atuais, [item]));
  };
  const [shortcutSetupOpen, setShortcutSetupOpen] = useState(false);
  const sharedImportRequestRef = useRef<string | null>(null);
  const sharedImportCompletionTimerRef = useRef<number | null>(null);
  const consumeShortcutDraft = useConsumeIosShortcutDraft();
  const [sharedImportElapsedSeconds, setSharedImportElapsedSeconds] = useState(0);
  const [sharedImportComplete, setSharedImportComplete] = useState(false);

  useEffect(() => {
    if (!open || (!sharedImportPending && !sharedImportComplete)) {
      setSharedImportElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const interval = window.setInterval(() => {
      setSharedImportElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [open, sharedImportPending, sharedImportComplete]);

  useEffect(() => () => {
    if (sharedImportCompletionTimerRef.current !== null) {
      window.clearTimeout(sharedImportCompletionTimerRef.current);
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(QUALIDADES_PERSONALIZADAS_STORAGE, JSON.stringify(qualidadesPersonalizadas));
    } catch {
      // O cadastro continua funcionando mesmo quando o navegador bloqueia o armazenamento local.
    }
  }, [qualidadesPersonalizadas]);

  useEffect(() => {
    if (!open) setShortcutSetupOpen(false);
  }, [open]);

  const limparRascunhoImportacao = () => {
    setImportRows([]);
    setImportFormaInvest("dinheiro");
    setImportDestino("estoque");
    setImportFornecedor("");
  };

  const prepararLinhasImportadas = (itens: Array<{ modelo: string; modeloOriginal?: string; quantidade: number; custo: string; qualidade: string }>) => {
    const rows: ImportRow[] = itens.map((it) => {
      const custo = (it.custo ?? "").replace(".", ",");
      const modeloBase = it.modelo ?? "";
      const qualidadeOriginal = it.qualidade ?? "";
      const marcadorSemAro = qualidadeEhMarcadorSemAro(qualidadeOriginal);
      const modelo = marcadorSemAro ? incluirMarcadorSemAro(modeloBase) : modeloBase;
      const modeloOriginalBase = it.modeloOriginal || modeloBase;
      const modeloOriginal = marcadorSemAro ? incluirMarcadorSemAro(modeloOriginalBase) : modeloOriginalBase;
      const qualidade = marcadorSemAro ? "" : normalizarQualidadeImportada(qualidadeOriginal);
      const pe = precosExistentes[`${modelo.toLowerCase().trim()}|${qualidade}`];
      return {
        modelo,
        modeloOriginal,
        qualidade,
        qualidadeImportadaOriginal: marcadorSemAro ? undefined : qualidadeOriginal,
        quantidade: String(it.quantidade ?? 1),
        valorCusto: custo,
        valorCliente: pe?.cliente || sugestaoPrecoCliente(custo),
        valorLojista: pe?.lojista || sugestaoPrecoLojista(custo),
      };
    });
    setImportRows(rows);
    setImportFormaInvest("dinheiro");
    setImportDestino("estoque");
    setImportFornecedor("");
    setImportOpen(true);
  };

  const handleNotaFile = async (file: File) => {
    setImportReading(true);
    try {
      const dataUrl: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("read"));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      const resp = await apiFetch("/api/pecas/importar-nota", {
        method: "POST",
        body: JSON.stringify({ fileBase64: base64, mimeType: file.type }),
      });
      const itens = (resp?.itens ?? []) as Array<{ modelo: string; modeloOriginal?: string; quantidade: number; custo: string; qualidade: string }>;
      if (itens.length === 0) {
        toast({ title: "Nenhuma peça encontrada", description: "Tente uma foto mais nítida da nota.", variant: "destructive" });
        return;
      }
      prepararLinhasImportadas(itens);
    } catch (error) {
      toast({
        title: "Não consegui ler a nota",
        description: error instanceof Error ? error.message : "Tente novamente com outra foto ou PDF.",
        variant: "destructive",
      });
    } finally {
      setImportReading(false);
    }
  };

  useEffect(() => {
    if (!open || !sharedImportId || sharedImportRequestRef.current === sharedImportId) return;
    sharedImportRequestRef.current = sharedImportId;
    setImportReading(true);
    void consumeShortcutDraft.mutateAsync({ data: { draftId: sharedImportId } })
      .then((result) => {
        if (!result.itens.length) throw new Error("Não encontrei peças neste PDF.");
        setSharedImportComplete(true);
        sharedImportCompletionTimerRef.current = window.setTimeout(() => {
          sharedImportCompletionTimerRef.current = null;
          prepararLinhasImportadas(result.itens);
          onSharedImportConsumed?.();
          setSharedImportComplete(false);
        }, 700);
      })
      .catch((error: unknown) => {
        const status = error && typeof error === "object" && "status" in error
          ? (error as { status?: unknown }).status
          : undefined;
        if (status === 401) return;
        toast({
          title: "Não consegui abrir a nota compartilhada",
          description: error instanceof Error ? error.message : "Compartilhe o PDF novamente pelo Atalho.",
          variant: "destructive",
        });
        onSharedImportConsumed?.();
      })
      .finally(() => setImportReading(false));
  }, [open, sharedImportId, consumeShortcutDraft, onSharedImportConsumed, toast]);

  const confirmImport = async (rows: ImportRow[], formaInvestimento: FormaInvest, destino: Destino, fornecedor: string) => {
      setImportSaving(true);
      try {
        if (destino === "encomenda") {
          await apiFetch("/api/encomendas", {
            method: "POST",
            body: JSON.stringify({
              fornecedor: fornecedor.trim(),
              formaInvestimento,
              itens: rows.map((r) => ({
                modelo: r.modelo.trim(),
                qualidade: r.qualidade.trim(),
                quantidade: parseInt(r.quantidade) || 0,
                valorCusto: r.valorCusto.trim(),
                valorCliente: r.valorCliente.trim(),
                valorLojista: r.valorLojista.trim(),
              })),
            }),
          });
          setQualidadesPersonalizadas((atuais) =>
            mesclarQualidadesPersonalizadas(atuais, rows),
          );
          qc.invalidateQueries({ queryKey: ["encomendas"] });
          setImportOpen(false);
          limparRascunhoImportacao();
          toast({ title: "🚚 Encomenda criada!", description: `${rows.length} ${rows.length === 1 ? "peça" : "peças"} na aba A Caminho. Confirme quando chegar.` });
          return;
        }
        const resp = await apiFetch("/api/pecas/importar/confirmar", {
        method: "POST",
        body: JSON.stringify({
          formaInvestimento,
          itens: rows.map((r) => ({
            modelo: r.modelo.trim(),
            qualidade: r.qualidade.trim(),
            quantidade: parseInt(r.quantidade) || 0,
            valorCusto: r.valorCusto.trim(),
            valorCliente: r.valorCliente.trim(),
            valorLojista: r.valorLojista.trim(),
            aliasModelo: r.modeloOriginal || r.modelo,
            correcaoPecaId: r.aplicarCorrecao ? r.correcaoPecaId : undefined,
            correcaoGemeaId: r.aplicarCorrecao ? r.correcaoGemeaId : undefined,
            expansaoCompatibilidadePecaId: r.expansaoCompatibilidadePecaId,
            expansaoCompatibilidadeGemeaId: r.expansaoCompatibilidadeGemeaId,
            modeloCompatibilidadeBase: r.modeloCompatibilidadeBase,
          })),
        }),
      });
      setQualidadesPersonalizadas((atuais) =>
        mesclarQualidadesPersonalizadas(atuais, rows),
      );
      invalidatePecas();
      setImportOpen(false);
      limparRascunhoImportacao();
      const criados = resp?.criados ?? (resp?.cadastrados ?? rows.length);
      const somados = resp?.somados ?? 0;
      const corrigidos = resp?.corrigidos ?? 0;
      const compatibilidadesExpandidas = resp?.compatibilidadesExpandidas ?? 0;
      const desc = somados > 0
        ? `${criados} nova(s) + ${somados} somada(s) ao estoque existente${corrigidos ? `, com ${corrigidos} nome(s) corrigido(s)` : ""}${compatibilidadesExpandidas ? `, ${compatibilidadesExpandidas} compatibilidade(s) adicionada(s) ao nome da tela` : ""}.`
        : `${criados} peças adicionadas nos dois setores.`;
      toast({ title: "Peças cadastradas!", description: desc });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Tente novamente.";
      toast({ title: "Erro ao cadastrar", description: msg, variant: "destructive" });
    } finally {
      setImportSaving(false);
    }
  };

  // ── Peça mutations ────────────────────────────────────────────────────────────
  const [previewData, setPreviewData] = useState<(Omit<Peca, "id"> & { formaInvestimento?: FormaInvest }) | null>(null);
  const [savingTwin, setSavingTwin] = useState(false);

  const addMutation = useMutation({
    mutationFn: (data: Omit<Peca, "id"> & { formaInvestimento?: FormaInvest }) => apiFetch("/api/pecas", { method: "POST", body: JSON.stringify({ ...data, setor }) }),
    onSuccess: (_response, data) => {
      registrarQualidadePersonalizada(data);
      invalidatePecas();
      setShowAdd(false);
      toast({ title: "Peça adicionada!" });
    },
    onError: () => toast({ title: "Erro ao salvar", variant: "destructive" }),
  });

  const adicionarAoPedidoMutation = useMutation({
    mutationFn: (peca: Peca) =>
      apiFetch("/api/pedidos", {
        method: "POST",
        body: JSON.stringify({
          modelo: peca.modelo,
          quantidade: 1,
          setor,
          qualidade: peca.qualidade,
        }),
      }),
    onSuccess: (_data, peca) => {
      qc.invalidateQueries({ queryKey: ["pedidos"] });
      toast({
        title: "Adicionado aos pedidos",
        description: `1 unidade de ${peca.modelo}. Itens repetidos serão somados.`,
      });
    },
    onError: (error) =>
      toast({
        title: "Não foi possível adicionar",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const criarEncomendaMutation = useMutation({
    mutationFn: (data: PecaSavePayload) =>
      apiFetch("/api/encomendas", {
        method: "POST",
        body: JSON.stringify({
          fornecedor: data.fornecedor ?? "",
            formaInvestimento: data.formaInvestimento,
            itens: [
              {
                modelo: data.modelo,
                qualidade: data.qualidade,
                quantidade: data.quantidade,
                valorCusto: data.valorCusto ?? "",
                valorCliente: data.valor,
                valorLojista: data.valorLojista ?? "",
              },
            ],
        }),
      }),
    onSuccess: (_response, data) => {
      registrarQualidadePersonalizada(data);
      qc.invalidateQueries({ queryKey: ["encomendas"] });
      setShowAdd(false);
    },
    onError: (err: unknown) => { const msg = err instanceof Error ? err.message : "Tente novamente."; toast({ title: "Erro ao criar encomenda", description: msg, variant: "destructive" }); },
  });

  const handleAddSubmit = (data: PecaSavePayload) => {
    if (data.destino === "encomenda") {
      criarEncomendaMutation.mutate(data);
      return;
    }
    if (setor === "cliente") {
      setPreviewData(data);
    } else {
      addMutation.mutate(data);
    }
  };

  const confirmTwin = async (precoLojista: string) => {
    if (!previewData) return;
    setSavingTwin(true);
    try {
      await apiFetch("/api/pecas/twin", {
        method: "POST",
        body: JSON.stringify({
          modelo: previewData.modelo,
          qualidade: previewData.qualidade,
          quantidade: previewData.quantidade,
          valorCusto: previewData.valorCusto,
          valorCliente: previewData.valor,
          valorLojista: precoLojista,
          formaInvestimento: previewData.formaInvestimento,
        }),
      });
      registrarQualidadePersonalizada(previewData);
      invalidatePecas();
      setPreviewData(null);
      setShowAdd(false);
      toast({ title: "Cadastrado nos dois setores!", description: previewData.modelo });
    } catch {
      toast({ title: "Erro ao salvar", description: "Nada foi salvo, tente novamente.", variant: "destructive" });
    } finally {
      setSavingTwin(false);
    }
  };
  const editMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: Omit<Peca, "id"> }) =>
      apiFetch(`/api/pecas/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    onSuccess: (_response, { data }) => {
      registrarQualidadePersonalizada(data);
      invalidatePecas();
      setEditingId(null);
      toast({ title: "Peça atualizada!" });
    },
    onError: () => toast({ title: "Erro ao salvar", variant: "destructive" }),
  });
  const adicionarEstoqueMutation = useMutation({
    mutationFn: ({ id, quantidade, valorCusto, formaInvestimento }: { id: number; quantidade: number; valorCusto: string; formaInvestimento: string }) =>
      apiFetch(`/api/pecas/${id}/adicionar-estoque`, { method: "POST", body: JSON.stringify({ quantidade, valorCusto, formaInvestimento }) }),
    onSuccess: (_, vars) => {
      invalidatePecas();
      setShowAdd(false);
      toast({ title: `+${vars.quantidade} un. adicionada${vars.quantidade > 1 ? "s" : ""} ao estoque! 📦` });
    },
    onError: () => toast({ title: "Erro ao adicionar estoque", variant: "destructive" }),
  });
  const deletePecaMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/pecas/${id}`, { method: "DELETE" }),
    onSuccess: () => { invalidatePecas(); setDeletingId(null); toast({ title: "Peça removida" }); },
    onError: () => toast({ title: "Erro ao remover", variant: "destructive" }),
  });

  const invalidateContas = () => qc.invalidateQueries({ queryKey: ["contas-receber"] });
  const invalidateCaixa = () => {
    qc.invalidateQueries({ queryKey: ["caixa"] });
    qc.invalidateQueries({ queryKey: ["caixa-sessoes"] });
    qc.invalidateQueries({ queryKey: ["financeiro-ia"] });
  };
  const [devolverDialogPeca, setDevolverDialogPeca] = useState<Peca | null>(null);
  const [devolverFornecedor, setDevolverFornecedor] = useState("");
  const devolverMutation = useMutation({
    mutationFn: ({ id, fornecedor }: { id: number; fornecedor: string }) =>
      apiFetch(`/api/pecas/${id}/devolver`, { method: "POST", body: JSON.stringify({ fornecedor }) }),
    onSuccess: (peca: Peca) => {
      invalidatePecas();
      qc.invalidateQueries({ queryKey: ["devolucoes"] });
      toast({ title: "✅ Devolvida ao fornecedor", description: `${peca.modelo} — Restam ${peca.quantidade} un.` });
      setDevolverDialogPeca(null);
      setDevolverFornecedor("");
    },
    onError: () => toast({ title: "Erro ao devolver", variant: "destructive" }),
  });
  const venderMutation = useMutation({
    mutationFn: (args: { id: number; fiado?: boolean; parcial?: boolean; pagamentoMisto?: boolean; nomeDevedor?: string; tipoDevedor?: string; formaPagamento?: string; splits?: Array<{ forma: string; valor: string }>; valorCustom?: string; valorPago?: string; dataPrevista?: string }) =>
      apiFetch(`/api/pecas/${args.id}/vender`, {
        method: "POST",
        body: JSON.stringify({
          fiado: args.fiado ?? false,
          parcial: args.parcial ?? false,
          pagamentoMisto: args.pagamentoMisto ?? false,
          nomeDevedor: args.nomeDevedor ?? "",
          tipoDevedor: args.tipoDevedor ?? "cliente",
          formaPagamento: args.formaPagamento ?? "dinheiro",
          splits: args.splits ?? null,
          valorCustom: args.valorCustom ?? null,
          valorPago: args.valorPago ?? null,
          dataPrevista: args.dataPrevista || null,
        }),
      }),
    onSuccess: (peca: Peca, vars) => {
      invalidatePecas();
      invalidateVendas();
      invalidateCaixa();
      if (vars.fiado || vars.parcial) invalidateContas();
      const tipoLabel = vars.parcial
        ? "Venda parcial registrada"
        : vars.fiado
        ? `📒 Fiado p/ ${vars.nomeDevedor}`
        : vars.splits
          ? "✅ Vendida (Misto)"
          : vars.formaPagamento === "pix"
            ? "✅ Vendida no PIX"
            : vars.formaPagamento && vars.formaPagamento !== "dinheiro"
              ? `💳 Vendida no ${LABELS_FORMA[vars.formaPagamento as FormaPagamento]}`
              : "✅ Vendida à vista";
      if (vars.parcial) {
        const saldo = parsePtBR(peca.valor) - parsePtBR(vars.valorPago ?? "0");
        toast({ title: "Venda parcial registrada", description: `Saldo pendente: ${formatMoney(String(saldo.toFixed(2)))}` });
      } else if (peca.quantidade === 0) {
        toast({ title: `${tipoLabel} — Estoque esgotado.`, description: `${peca.modelo}` });
      } else {
        toast({ title: `${tipoLabel} — Restam ${peca.quantidade} un.`, description: peca.modelo });
      }
      setVenderDialogPeca(null);
      setFiadoNome("");
      setFiadoStep("choose");
      setMistoSplits([]);
      setMistoForma("dinheiro");
      setMistoValor("");
      setParcialValorPago("");
      setParcialQuitacaoComDesconto(false);
      setParcialDataPrevista("");
      setParcialMisto(false);
      setParcialSplits([]);
      setParcialSplitValor("");
    },
    onError: (error: Error) => toast({
      title: "Erro ao registrar venda",
      description: error.message,
      variant: "destructive",
    }),
  });
  const usoProprioMutation = useMutation({
    mutationFn: ({ id, formaPagamento }: { id: number; formaPagamento: "dinheiro" | "pix" }) =>
      apiFetch(`/api/pecas/${id}/uso-proprio`, {
        method: "POST",
        body: JSON.stringify({ formaPagamento }),
      }),
    onSuccess: (peca: Peca) => {
      invalidatePecas();
      invalidateVendas();
      invalidateCaixa();
      toast({
        title: "🔧 Uso próprio registrado",
        description: `${peca.modelo} — Restam ${peca.quantidade} un.`,
      });
      setVenderDialogPeca(null);
      setFiadoStep("choose");
    },
    onError: (error: Error) => toast({
      title: "Erro ao registrar uso próprio",
      description: error.message,
      variant: "destructive",
    }),
  });

  // ── Modo Espera ───────────────────────────────────────────────────────────
  interface PecaEspera {
    id: number; pecaId: number; modelo: string; qualidade: string;
    valor: string; setor: string; status: string; observacao: string; createdAt: string;
  }
  const { data: esperaItems = [], refetch: refetchEspera } = useQuery<PecaEspera[]>({
    queryKey: ["pecas-espera"],
    queryFn: () => apiFetch("/api/espera"),
    enabled: open,
    refetchInterval: open ? 30000 : false,
  });
  const [esperaPagandoId, setEsperaPagandoId] = useState<number | null>(null);
  const [esperaFiadoStep, setEsperaFiadoStep] = useState<"choose" | "avista" | "cartao" | "misto" | "fiado">("choose");
  const [esperaTemDesconto, setEsperaTemDesconto] = useState(false);
  const [esperaValorDesconto, setEsperaValorDesconto] = useState("");
  const [esperaMistoSplits, setEsperaMistoSplits] = useState<Array<{ forma: string; valor: string }>>([]);
  const [esperaMistoForma, setEsperaMistoForma] = useState<string>("dinheiro");
  const [esperaMistoValor, setEsperaMistoValor] = useState<string>("");
  const [esperaFiadoNome, setEsperaFiadoNome] = useState("");
  const [esperaFiadoTipo, setEsperaFiadoTipo] = useState<"cliente" | "lojista">("cliente");
  const [esperaFiadoData, setEsperaFiadoData] = useState("");
  const esperaMutation = useMutation({
    mutationFn: (args: { pecaId: number; observacao?: string }) =>
      apiFetch("/api/espera", { method: "POST", body: JSON.stringify({ pecaId: args.pecaId, observacao: args.observacao ?? "" }) }),
    onSuccess: () => {
      invalidatePecas();
      qc.invalidateQueries({ queryKey: ["pecas-espera"] });
      setVenderDialogPeca(null);
      setFiadoStep("choose");
      toast({ title: "⏳ Reservado! Aguardando pagamento." });
    },
    onError: () => toast({ title: "Erro ao reservar", variant: "destructive" }),
  });
  const esperaPagarMutation = useMutation({
    mutationFn: (args: { id: number; formaPagamento?: string; splits?: Array<{ forma: string; valor: string }>; fiado?: boolean; nomeDevedor?: string; tipoDevedor?: string; dataRecebimento?: string; valorCustom?: string }) =>
      apiFetch(`/api/espera/${args.id}/pagar`, { method: "POST", body: JSON.stringify({ formaPagamento: args.formaPagamento, splits: args.splits, fiado: args.fiado, nomeDevedor: args.nomeDevedor, tipoDevedor: args.tipoDevedor, dataRecebimento: args.dataRecebimento || null, valorCustom: args.valorCustom || null }) }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["pecas-espera"] });
      invalidateCaixa();
      invalidateVendas();
      if (vars.fiado) invalidateContas();
      setEsperaPagandoId(null);
      setEsperaFiadoStep("choose");
      setEsperaTemDesconto(false);
      setEsperaValorDesconto("");
      setEsperaFiadoNome("");
      setEsperaFiadoData("");
      setEsperaMistoSplits([]);
      toast({ title: "✅ Pagamento registrado!" });
    },
    onError: () => toast({ title: "Erro ao registrar pagamento", variant: "destructive" }),
  });
  const esperaCancelarMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/espera/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidatePecas();
      qc.invalidateQueries({ queryKey: ["pecas-espera"] });
      toast({ title: "Reserva cancelada — estoque restaurado" });
    },
    onError: () => toast({ title: "Erro ao cancelar", variant: "destructive" }),
  });

  // ── Contas a Receber ──────────────────────────────────────────────────────────
  interface ContaResumo {
    conta: { id: number; nome: string; tipo: string; createdAt: string; closedAt: string | null };
    itens: Array<{ id: number; vendaId?: number | null; modelo: string; qualidade: string; valor: string; formaPagamento: string | null; dataRecebimento: string | null; devolvidaAt: string | null; createdAt: string }>;
    pagamentos: Array<{ id: number; valor: string; formaPagamento: string | null; createdAt: string }>;
    totalItens: number;
    totalPago: number;
    saldo: number;
  }
  const { data: contas = [], isLoading: contasLoading } = useQuery<ContaResumo[]>({
    queryKey: ["contas-receber"],
    queryFn: () => apiFetch("/api/contas-receber"),
    enabled: open,
  });
  const pagarMutation = useMutation({
    mutationFn: ({ contaId, valor, formaPagamento, splits }: { contaId: number; valor: string; formaPagamento?: string; splits?: Array<{ forma: string; valor: string }> }) =>
      apiFetch(`/api/contas-receber/${contaId}/pagamento`, { method: "POST", body: JSON.stringify({ valor, formaPagamento: formaPagamento ?? null, splits: splits ?? null }) }),
    onSuccess: () => { invalidateContas(); qc.invalidateQueries({ queryKey: ["/api/caixa"] }); qc.invalidateQueries({ queryKey: ["financeiro-ia"] }); setPagandoContaId(null); setPagamentoValor(""); setPagamentoForma("dinheiro"); setPagamentoMisto(false); setPagamentoMistoSplits([]); setPagamentoMistoForma("dinheiro"); setPagamentoMistoValor(""); toast({ title: "💰 Pagamento registrado!" }); },
    onError: (error: Error) => toast({ title: "Erro ao registrar pagamento", description: error.message, variant: "destructive" }),
  });
  const apagarContaMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/contas-receber/${id}`, { method: "DELETE" }),
    onSuccess: () => { invalidateContas(); qc.invalidateQueries({ queryKey: ["financeiro-ia"] }); setDeletingContaId(null); toast({ title: "Conta apagada" }); },
    onError: () => toast({ title: "Erro ao apagar conta", variant: "destructive" }),
  });
  const apagarItemMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/contas-receber/itens/${id}`, { method: "DELETE" }),
    onSuccess: () => { invalidateContas(); qc.invalidateQueries({ queryKey: ["financeiro-ia"] }); setDeletingItemId(null); toast({ title: "Item removido" }); },
    onError: () => toast({ title: "Erro ao remover", variant: "destructive" }),
  });
  const devolverItemMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/contas-receber/itens/${id}/devolver`, { method: "POST" }),
    onSuccess: () => {
      invalidateContas();
      invalidatePecas();
      invalidateVendas();
      invalidateCaixa();
      qc.invalidateQueries({ queryKey: ["financeiro-ia"] });
      setReturningItemId(null);
       toast({ title: "Peça devolvida ao estoque", description: "A peça voltou ao estoque e ficou marcada como devolvida no histórico." });
    },
    onError: (error: Error) => toast({ title: "Não foi possível devolver a peça", description: error.message, variant: "destructive" }),
  });
  const apagarPagamentoMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/contas-receber/pagamentos/${id}`, { method: "DELETE" }),
    onSuccess: () => { invalidateContas(); qc.invalidateQueries({ queryKey: ["/api/caixa"] }); qc.invalidateQueries({ queryKey: ["financeiro-ia"] }); setDeletingPagamentoId(null); toast({ title: "Pagamento removido" }); },
    onError: () => toast({ title: "Erro ao remover", variant: "destructive" }),
  });
  const addItemMutation = useMutation({
    mutationFn: ({ contaId, descricao, valor, formaPagamento, dataRecebimento, pecaId }: { contaId: number; descricao: string; valor: string; formaPagamento: string; dataRecebimento?: string; pecaId?: number }) =>
      apiFetch(`/api/contas-receber/${contaId}/item`, { method: "POST", body: JSON.stringify({ descricao, valor, formaPagamento, dataRecebimento: dataRecebimento || null, pecaId: pecaId ?? null }) }),
    onSuccess: () => { invalidateContas(); invalidatePecas(); invalidateVendas(); setAddItemContaId(null); setItemDescricao(""); setItemValor(""); setItemJuro(""); setItemForma("fiado"); setItemData(""); setItemPecaSel(null); toast({ title: "📒 Item adicionado e estoque atualizado!" }); },
    onError: (error: Error) => toast({ title: "Erro ao adicionar item", description: error.message, variant: "destructive" }),
  });
  const novoServicoMutation = useMutation({
    mutationFn: (data: { nome: string; tipo: string; descricao: string; valor: string; dataRecebimento?: string }) =>
      apiFetch("/api/contas-receber/novo-servico", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => { invalidateContas(); setShowNovoServico(false); setServNome(""); setServDescricao(""); setServValor(""); setServJuro(""); setServData(""); setServPecaSel(null); toast({ title: "📒 Serviço fiado registrado!" }); },
    onError: () => toast({ title: "Erro ao registrar serviço", variant: "destructive" }),
  });
  const totalAReceber = contas.reduce((a, c) => a + (c.saldo > 0 ? c.saldo : 0), 0);
  const contasAbertas = contas.filter((c) => c.conta.closedAt === null);

  // Sugestões de contas abertas: a busca inclui Cliente e Lojista.
  // Ao escolher uma conta, o tipo correto acompanha o nome selecionado.
  const servNomeNorm = normNome(servNome);
  const contasSugeridasServ = servNome.trim().length >= 2
    ? contas
        .filter((c) => c.conta.closedAt === null && c.saldo > 0 && nomeCombinaComBusca(servNome, c.conta.nome))
        .sort((a, b) => {
          const aExata = normNome(a.conta.nome) === servNomeNorm;
          const bExata = normNome(b.conta.nome) === servNomeNorm;
          if (aExata !== bExata) return aExata ? -1 : 1;
          const aTipo = a.conta.tipo === servTipo;
          const bTipo = b.conta.tipo === servTipo;
          if (aTipo !== bTipo) return aTipo ? -1 : 1;
          return b.saldo - a.saldo;
        })
        .slice(0, 5)
    : [];
  const contaExataServ = contasSugeridasServ.find((c) => normNome(c.conta.nome) === servNomeNorm);

    // Sugestões de peças do estoque ao digitar o serviço (ex: "tela do g24" acha "TELA G24")
    const normPecaBusca = (t: string) =>
      t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    const servPecasBase = servTipo === "cliente" ? pecasClienteAll : pecasLojistaAll;
    const servPecaSugestoes = (() => {
      if (servPecaSel) return [];
      const q = normPecaBusca(servDescricao);
      if (q.length < 2) return [];
      const palavras = q.split(" ").filter((w) => w.length >= 2 && !["do", "da", "de"].includes(w));
      if (palavras.length === 0) return [];
      return servPecasBase
        .filter((p) => {
          const m = normPecaBusca(`${p.modelo} ${p.qualidade}`);
          return palavras.every((w) => m.includes(w));
        })
        .slice(0, 5);
    })();

  // Sugestões clicáveis para o fluxo de venda FIADO de peça.
  // Ordena a conta com nome exato antes das parecidas e preserva o nome
  // canônico salvo no banco quando o usuário escolhe uma sugestão.
  const fiadoNomeNorm = normNome(fiadoNome);
  const contasFiadoCorrespondentes = fiadoNome.trim().length >= 2
    ? contas
        .filter((c) => c.conta.closedAt === null && c.saldo > 0 && nomeCombinaComBusca(fiadoNome, c.conta.nome))
        .sort((a, b) => {
          const aExata = normNome(a.conta.nome) === fiadoNomeNorm;
          const bExata = normNome(b.conta.nome) === fiadoNomeNorm;
          if (aExata !== bExata) return aExata ? -1 : 1;
          const aTipo = a.conta.tipo === fiadoTipo;
          const bTipo = b.conta.tipo === fiadoTipo;
          if (aTipo !== bTipo) return aTipo ? -1 : 1;
          return b.saldo - a.saldo;
        })
    : [];
  const contaExataFiado = contasFiadoCorrespondentes.find((c) => normNome(c.conta.nome) === fiadoNomeNorm);
  const contasSugeridasFiado = contasFiadoCorrespondentes
    .filter((c) => normNome(c.conta.nome) !== fiadoNomeNorm)
    .slice(0, 5);
  const trocarTipoVenda = (tipo: "cliente" | "lojista") => {
    setFiadoTipo(tipo);
    const lista = tipo === "cliente" ? pecasClienteAll : pecasLojistaAll;
    const correspondente = lista
      .filter((peca) =>
        peca.modelo.trim().toLowerCase() === venderDialogPeca?.modelo.trim().toLowerCase()
        && peca.qualidade.trim().toLowerCase() === venderDialogPeca?.qualidade.trim().toLowerCase()
      )
      .sort((a, b) => b.id - a.id)[0];
    if (correspondente) {
      setVenderDialogPeca(correspondente);
      if (fiadoStep === "parcial") {
        setParcialValorPago(correspondente.valor);
        setParcialSplits([]);
      }
    }
  };
  const fiadoPrecoKey = venderDialogPeca
    ? `${venderDialogPeca.modelo.toLowerCase().trim()}|${venderDialogPeca.qualidade}`
    : "";
  const fiadoPrecos = precosExistentes[fiadoPrecoKey];
  const renderTipoVendaButtons = () => (
    <div className="flex gap-1 mt-1 mb-2">
        <button
          type="button"
          data-testid="button-fiado-tipo-cliente"
          onClick={() => trocarTipoVenda("cliente")}
          className={`flex-1 h-9 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 ${fiadoTipo === "cliente" ? "bg-purple-600 text-white" : "bg-gray-100 text-gray-600"}`}
        >
          <User className="w-3.5 h-3.5" /> Cliente
          {fiadoPrecos?.cliente
            ? ` · ${formatMoney(fiadoPrecos.cliente)}`
            : ""}
        </button>
        <button
          type="button"
          data-testid="button-fiado-tipo-lojista"
          onClick={() => trocarTipoVenda("lojista")}
          className={`flex-1 h-9 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 ${fiadoTipo === "lojista" ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-600"}`}
        >
          <Store className="w-3.5 h-3.5" /> Lojista
          {fiadoPrecos?.lojista
            ? ` · ${formatMoney(fiadoPrecos.lojista)}`
            : ""}
        </button>
    </div>
  );
  const renderFiadoDevedor = (label: string) => (
    <div>
      <label className="text-xs font-semibold text-muted-foreground">{label}</label>
      {renderTipoVendaButtons()}
      <Input
        data-testid="input-fiado-devedor"
        placeholder="Nome do cliente ou lojista"
        value={fiadoNome}
        onChange={(e) => setFiadoNome(e.target.value)}
        list="fiado-nomes"
        className="h-10"
      />
      <datalist id="fiado-nomes">
        {[...new Set(contas.filter((conta) => conta.conta.closedAt === null && conta.saldo > 0).map((conta) => conta.conta.nome))].map((nome) => (
          <option key={nome} value={nome} />
        ))}
      </datalist>
      {contaExataFiado && (
        <button
          type="button"
          data-testid="button-usar-conta-fiado-exata"
          onClick={() => { setFiadoNome(contaExataFiado.conta.nome); setFiadoTipo(contaExataFiado.conta.tipo === "lojista" ? "lojista" : "cliente"); }}
          className="mt-1.5 w-full text-left rounded-lg bg-green-50 border border-green-300 px-2.5 py-2 text-[11px] text-green-900 hover:bg-green-100"
        >
          Usar conta de <b>{contaExataFiado.conta.nome}</b> · saldo atual {fmtBRL(contaExataFiado.saldo)}. O valor será somado a essa conta.
        </button>
      )}
      {contasSugeridasFiado.map((conta) => (
        <button
          type="button"
          key={conta.conta.id}
          data-testid={`button-usar-conta-fiado-${conta.conta.id}`}
          onClick={() => { setFiadoNome(conta.conta.nome); setFiadoTipo(conta.conta.tipo === "lojista" ? "lojista" : "cliente"); }}
          className="mt-1.5 w-full text-left rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-2 text-[11px] text-amber-900 hover:bg-amber-100"
        >
          Usar <b>{conta.conta.nome}</b> — já deve {fmtBRL(conta.saldo)}. Toque para juntar nesta conta.
        </button>
      ))}
      {!contaExataFiado && contasSugeridasFiado.length === 0 && (
        <div className="text-[10px] text-muted-foreground mt-1">
          Ao confirmar, uma conta aberta com esse nome e tipo receberá o lançamento; se não existir, criarei uma nova.
        </div>
      )}
    </div>
  );
  // Compartilhar extrato de débito como IMAGEM (cartão Ismael Cell, gerado dinamicamente)
  const handleShareExtrato = useCallback(async (c: ContaResumo) => {
    setGeneratingShare(true);
    try {
      // Desenha a imagem pixel a pixel (canvas 2D) — sai idêntico em qualquer
      // aparelho. NÃO usa html2canvas (renderiza torto no Safari do iPhone).
      const blob = await generateExtratoBlob({
        nome: c.conta.nome,
        saldo: c.saldo,
        itens: c.itens,
        pagamentos: c.pagamentos,
        totalItens: c.totalItens,
        totalPago: c.totalPago,
      });
      const nomeArq = c.conta.nome.replace(/\s+/g, "-");
      const file = new File([blob], `extrato-${nomeArq}.png`, { type: "image/png" });
      const url = URL.createObjectURL(blob);
      setSharePreview({ url, file, modelo: `Extrato de ${c.conta.nome}` });
      setGeneratingShare(false);
    } catch {
      setGeneratingShare(false);
      toast({ title: "Não foi possível gerar a imagem", variant: "destructive" });
    }
  }, [toast]);

  // ── Garantia mutations ────────────────────────────────────────────────────────
  const addGarantiaMutation = useMutation({
    mutationFn: (data: { modelo: string; qualidade: string; lojista: string; motivo: string; pecaId?: number; valor?: string }) =>
      apiFetch("/api/garantias-peca", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => { invalidateGarantias(); invalidatePecas(); setShowGarantiaForm(false); setGarantiaDialogPeca(null); setGarantiaMotivo(""); setGarantiaLojista(""); setGarantiaOutros(false); toast({ title: "✅ Registrado em garantia! Peça removida do estoque." }); },
    onError: (e: Error) => toast({ title: e.message || "Erro ao registrar", variant: "destructive" }),
  });
  const updateStatusMutation = useMutation({
    mutationFn: ({ id, status, devolverEstoque }: { id: number; status: string; devolverEstoque?: boolean }) =>
      apiFetch(`/api/garantias-peca/${id}`, { method: "PATCH", body: JSON.stringify({ status, devolverEstoque }) }),
    onSuccess: (_data, vars) => { invalidateGarantias(); if (vars.devolverEstoque) invalidatePecas(); toast({ title: vars.devolverEstoque ? "✅ Trocado — peça devolvida ao estoque!" : "Status atualizado!" }); },
    onError: () => toast({ title: "Erro ao atualizar", variant: "destructive" }),
  });
  const deleteGarantiaMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/garantias-peca/${id}`, { method: "DELETE" }),
    onSuccess: () => { invalidateGarantias(); setDeletingGarantiaId(null); toast({ title: "Registro removido" }); },
    onError: () => toast({ title: "Erro ao remover", variant: "destructive" }),
  });

  // ── Share ─────────────────────────────────────────────────────────────────────
  // Etapa 1: gera a imagem (pode demorar). NÃO chama navigator.share aqui
  // porque o iOS exige que share seja chamado num gesto fresco do usuário.
  const handleShare = useCallback(async (peca: Peca) => {
    setShareDate(new Date().toLocaleDateString("pt-BR"));
    setSharingPeca(peca);
    setGeneratingShare(true);
    try {
      const html2canvas = html2canvasRef.current ?? (await import("html2canvas")).default;
      html2canvasRef.current = html2canvas;
      // Aguarda o React montar o cartão oculto. No primeiro toque, uma única
      // animação de quadro às vezes capturava o cartão antes de concluir o layout.
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const el = shareRef.current;
      if (!el) throw new Error("Cartão de compartilhamento não foi montado");
      await document.fonts?.ready;
      await Promise.all(Array.from(el.querySelectorAll("img")).map(async (img) => {
        if (typeof img.decode === "function") await img.decode();
        else if (!img.complete) await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("Não foi possível carregar a imagem do cartão"));
        });
      }));
      if (setor === "cliente" && bgImgRef.current && !bgImgRef.current.complete) {
        await new Promise<void>((resolve, reject) => {
          bgImgRef.current!.onload = () => resolve();
          bgImgRef.current!.onerror = () => reject(new Error("Não foi possível carregar o fundo do cartão"));
        });
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const canvas = await html2canvas(el, { backgroundColor: setor === "cliente" ? "#000000" : "#ffffff", scale: 1.5, useCORS: true, logging: false });
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Não foi possível finalizar a imagem")), "image/png");
      });
      const file = new File([blob], `${peca.modelo.replace(/\s+/g, "-")}.png`, { type: "image/png" });
      const url = URL.createObjectURL(blob);
      setSharePreview({ url, file, modelo: peca.modelo });
    } catch {
      toast({ title: "Não foi possível gerar a imagem", variant: "destructive" });
    } finally {
      setSharingPeca(null);
      setGeneratingShare(false);
    }
  }, [toast, setor]);

  // Etapa 2: o usuário toca em "Compartilhar" no preview — gesto fresco.
  const confirmShare = useCallback(async () => {
    if (!sharePreview) return;
    const { file, modelo, url } = sharePreview;
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `${modelo} — Ismael Cell` });
      } else {
        const a = document.createElement("a");
        a.href = url; a.download = file.name; a.click();
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        const a = document.createElement("a");
        a.href = url; a.download = file.name; a.click();
      }
    }
  }, [sharePreview]);

  const closeSharePreview = useCallback(() => {
    if (sharePreview) URL.revokeObjectURL(sharePreview.url);
    setSharePreview(null);
  }, [sharePreview]);

  const lowStock = pecas.filter((p) => p.quantidade <= 1);
  const zeroStock = pecas.filter((p) => p.quantidade === 0);
  const pecasDaLista = search.trim()
    ? pecas
    : showZeroStock
      ? zeroStock
      : lowStock;
  const sharedImportElapsedLabel = `${Math.floor(sharedImportElapsedSeconds / 60)}:${String(sharedImportElapsedSeconds % 60).padStart(2, "0")}`;
  const sharedImportProgress = sharedImportComplete
    ? 100
    : Math.min(90, Math.round(90 * sharedImportElapsedSeconds / 25));
  const sharedImportSlow = sharedImportElapsedSeconds >= 30 && !sharedImportComplete;
  const sharedImportRingCircumference = 2 * Math.PI * 48;
  // Joga as peças ZERADAS (0 em estoque) para o final da lista, sem perder a
  // ordem original entre as demais — assim as que ainda têm estoque ficam no topo.
  const ordenarPorEstoque = (lista: Peca[]) =>
    [...lista].sort((a, b) => (a.quantidade <= 0 ? 1 : 0) - (b.quantidade <= 0 ? 1 : 0));
  const pendentes = garantias.filter((g) => g.status === "pendente");

  return (
    <>
    <Dialog open={open && !sharedImportPending && !sharedImportComplete} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-lg w-full max-h-[90vh] flex flex-col min-h-0 overflow-hidden p-0 gap-0">

        {/* Header */}
        <DialogHeader className="px-4 pt-4 pb-0 shrink-0">
          <DialogTitle className="flex items-center gap-2 mb-3">
            {soloTab && aba === "espera"
              ? <><Timer className="w-5 h-5 text-amber-500" /> Modo Espera</>
              : soloTab && aba === "devolucoes"
              ? <><Undo2 className="w-5 h-5 text-orange-500" /> Devoluções ao Fornecedor</>
              : <><Package className="w-5 h-5 text-primary" /> Catálogo de Peças</>
            }
          </DialogTitle>

          {/* Tabs */}
          {!soloTab && (
          <div className="flex gap-1 bg-muted rounded-lg p-1 overflow-x-auto scrollbar-hide">
            <button
              onClick={() => setAba("pecas")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "pecas" ? "bg-white shadow text-primary" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Package className="w-3.5 h-3.5" /> Peças
              {lowStock.length > 0 && (
                <span className="bg-amber-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">{lowStock.length}</span>
              )}
            </button>
            <button
              onClick={() => setAba("pedidos")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "pedidos" ? "bg-white shadow text-indigo-600" : "text-muted-foreground hover:text-foreground"}`}
            >
              <ShoppingCart className="w-3.5 h-3.5" /> Pedidos
            </button>
            <button
              onClick={() => setAba("garantias")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "garantias" ? "bg-white shadow text-amber-600" : "text-muted-foreground hover:text-foreground"}`}
            >
              <ShieldAlert className="w-3.5 h-3.5" /> Garantias
              {pendentes.length > 0 && (
                <span className="bg-amber-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">{pendentes.length}</span>
              )}
            </button>
            <button
              onClick={() => setAba("historico")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "historico" ? "bg-white shadow text-green-700" : "text-muted-foreground hover:text-foreground"}`}
            >
              <ShoppingBag className="w-3.5 h-3.5" /> Histórico
            </button>
            <button
              onClick={() => setAba("encomendas")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "encomendas" ? "bg-white shadow text-blue-600" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Truck className="w-3.5 h-3.5" /> A Caminho
            </button>
            <button
              onClick={() => setAba("espera")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "espera" ? "bg-white shadow text-amber-600" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Timer className="w-3.5 h-3.5" />
              Espera
              {esperaItems.filter(e => e.status === "aguardando").length > 0 && (
                <span className="bg-amber-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
                  {esperaItems.filter(e => e.status === "aguardando").length}
                </span>
              )}
            </button>
            <button
              onClick={() => setAba("devolucoes")}
              className={`shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all ${aba === "devolucoes" ? "bg-white shadow text-orange-600" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Undo2 className="w-3.5 h-3.5" />
              Devol.
              {devolucoes.length > 0 && (
                <span className="bg-orange-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">{devolucoes.length}</span>
              )}
            </button>
          </div>
          )}
        </DialogHeader>

        {/* ── ABA PEÇAS ──────────────────────────────────────────────────────── */}
        {aba === "pecas" && (
          <>
            <div className="px-4 pt-3 pb-2 shrink-0 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border bg-blue-50 border-blue-200 px-3 py-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-blue-700">Custo total</div>
                  <div className="text-base font-extrabold text-blue-800 leading-tight">{fmtBRL(totaisEstoque.custo)}</div>
                  <div className="text-[10px] text-blue-700/70">{pecasTodas.reduce((a, p) => a + (p.quantidade || 0), 0)} un. em estoque</div>
                </div>
                <div className="rounded-xl border bg-green-50 border-green-200 px-3 py-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-green-700">Venda total</div>
                  <div className="text-base font-extrabold text-green-800 leading-tight">{fmtBRL(totaisEstoque.venda)}</div>
                  <div className="text-[10px] text-green-700/70">Lucro: {fmtBRL(totaisEstoque.venda - totaisEstoque.custo)}</div>
                </div>
              </div>
              {lowStock.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span><strong>{lowStock.length}</strong> {lowStock.length === 1 ? "peça com estoque mínimo" : "peças com estoque mínimo"} (1 unidade — hora de comprar!)</span>
                </div>
              )}
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input className="pl-9" placeholder="Buscar modelo ou qualidade..." value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                   <Button
                  size="sm"
                  variant="outline"
                  className="border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={importReading}
                >
                  {importReading ? (
                    <><RefreshCw className="w-4 h-4 mr-1 animate-spin" /> Lendo...</>
                  ) : (
                    <><Package className="w-4 h-4 mr-1" /> Importar</>
                  )}
                </Button>
                <Button size="sm" onClick={() => { setShowAdd(true); setEditingId(null); }}>
                  <Plus className="w-4 h-4 mr-1" /> Nova
                </Button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleNotaFile(f);
                  e.target.value = "";
                }}
              />
              <div className="-mt-1 flex justify-end">
                <Button type="button" variant="link" size="sm" className="h-7 px-1 text-xs" onClick={() => setShortcutSetupOpen(true)}>
                  <Share2 className="mr-1.5 h-3.5 w-3.5" />
                  Configurar Atalho no iPhone
                </Button>
              </div>
              <IosShortcutSetupDialog open={shortcutSetupOpen} onOpenChange={setShortcutSetupOpen} />
              <PreviewLojistaDialog
                open={previewData !== null}
                data={previewData}
                onConfirm={confirmTwin}
                onCancel={() => { setPreviewData(null); setShowAdd(false); }}
                onVoltar={() => setPreviewData(null)}
                loading={savingTwin}
              />
              <ImportarNotaDialog
                open={importOpen}
                itensIniciais={importRows}
                pecasExistentesCarregadas={
                  pecasClienteCarregadas &&
                  pecasLojistaCarregadas &&
                  !pecasClienteCarregando &&
                  !pecasLojistaCarregando
                }
                pecasExistentes={montarPecasExistentesImport(pecasClienteAll, pecasLojistaAll)}
                qualidadesPersonalizadas={qualidadesPersonalizadas}
                precosExistentes={precosExistentes}
                onConfirm={confirmImport}
                onClose={() => { if (!importSaving) setImportOpen(false); }}
                onCancel={() => { if (!importSaving) { setImportOpen(false); limparRascunhoImportacao(); setImportFormaInvest("dinheiro"); setImportDestino("estoque"); setImportFornecedor(""); } }}
                onDraftChange={({ rows, formaInvest, destino, fornecedor }) => {
                  setImportRows(rows);
                  setImportFormaInvest(formaInvest);
                  setImportDestino(destino);
                  setImportFornecedor(fornecedor);
                }}
                formaInvestInicial={importFormaInvest}
                destinoInicial={importDestino}
                fornecedorInicial={importFornecedor}
                loading={importSaving}
              />
            </div>

            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {showAdd && (
                  <PecaForm
                    existentes={[...pecasClienteAll, ...pecasLojistaAll]}
                    qualidadesPersonalizadas={qualidadesPersonalizadas}
                    onSave={handleAddSubmit}
                    onCancel={() => { setShowAdd(false); setPreviewData(null); }}
                    loading={addMutation.isPending || savingTwin}
                    pedirInvestimento
                    adicionandoEstoque={adicionarEstoqueMutation.isPending}
                    onAdicionarEstoque={(peca, qtd, custo, forma) =>
                      adicionarEstoqueMutation.mutate({ id: peca.id, quantidade: qtd, valorCusto: custo, formaInvestimento: forma })
                    }
                  />
                )}
                {!search.trim() && !showZeroStock && lowStock.length === 0 && (
                <div className="text-center py-12 text-muted-foreground text-sm">
                  <Search className="w-8 h-8 mx-auto mb-3 opacity-30" />
                  <p className="font-medium">Digite para pesquisar</p>
                  <p className="text-xs mt-1 opacity-70">Ex: "Tela A03", "Bateria S21"...</p>
                </div>
              )}
              {!search.trim() && (
                <div className="flex flex-wrap items-center gap-2 px-1 pt-1">
                  <button
                    type="button"
                    aria-pressed={!showZeroStock}
                    disabled={showAdd || editingId !== null || deletingId !== null}
                    onClick={() => setShowZeroStock(false)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold uppercase tracking-wide transition-colors disabled:opacity-50 ${!showZeroStock ? "border-amber-200 bg-amber-50 text-amber-700" : "border-transparent text-amber-700 hover:bg-amber-50"}`}
                  >
                    Estoque baixo — comprar
                    <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] leading-none">{lowStock.length}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={showZeroStock}
                    disabled={showAdd || editingId !== null || deletingId !== null}
                    onClick={() => { setShowZeroStock(true); setExpandedId(null); }}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold uppercase tracking-wide transition-colors disabled:opacity-50 ${showZeroStock ? "border-blue-200 bg-blue-50 text-blue-700" : "border-transparent text-blue-700 hover:bg-blue-50"}`}
                  >
                    Estoque zero
                    <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] leading-none">{zeroStock.length}</span>
                  </button>
                </div>
              )}
              {search.trim() && pecasLoading && <div className="text-center py-8 text-muted-foreground text-sm">Carregando...</div>}
              {search.trim() && !pecasLoading && pecas.length === 0 && <div className="text-center py-10 text-muted-foreground text-sm">Nenhuma peça encontrada para "<strong>{search}</strong>".</div>}
              {!search.trim() && showZeroStock && zeroStock.length === 0 && (
                <div className="text-center py-10 text-muted-foreground text-sm">
                  <Package className="w-8 h-8 mx-auto mb-3 opacity-30" />
                  <p className="font-medium">Nenhuma peça com estoque zero</p>
                </div>
              )}
              {ordenarPorEstoque(pecasDaLista).map((peca) => (
                <div key={peca.id}>
                  {editingId === peca.id ? (
                    <PecaForm initial={peca} existentes={[...pecasClienteAll, ...pecasLojistaAll]} qualidadesPersonalizadas={qualidadesPersonalizadas} onSave={(data) => editMutation.mutate({ id: peca.id, data })} onCancel={() => setEditingId(null)} loading={editMutation.isPending} />
                  ) : deletingId === peca.id ? (
                    <div className="border border-red-200 bg-red-50 rounded-xl p-3 flex items-center justify-between gap-3">
                      <span className="text-sm text-red-700">Remover <strong>{peca.modelo}</strong>?</span>
                      <div className="flex gap-2 shrink-0">
                        <Button size="sm" variant="ghost" onClick={() => setDeletingId(null)}>Não</Button>
                        <Button size="sm" variant="destructive" onClick={() => deletePecaMutation.mutate(peca.id)} disabled={deletePecaMutation.isPending}>
                          {deletePecaMutation.isPending ? "..." : "Sim"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className={`border rounded-xl p-3 bg-white space-y-2 cursor-pointer ${peca.quantidade === 0 ? "border-gray-300 opacity-70" : peca.quantidade <= 1 ? "border-amber-300 bg-amber-50/40" : ""}`}
                      onClick={() => setExpandedId((cur) => (cur === peca.id ? null : peca.id))}
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-sm truncate flex items-center gap-2">
                            {peca.modelo}
                            {peca.quantidade === 0 && (
                              <span className="text-[10px] font-bold uppercase bg-gray-200 text-gray-500 px-2 py-0.5 rounded-full">Esgotado</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-medium">{peca.qualidade}</span>
                            <span className="text-xs text-muted-foreground font-semibold">{formatMoney(peca.valor)}</span>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className={`text-lg font-bold ${peca.quantidade === 0 ? "text-gray-400" : peca.quantidade <= 1 ? "text-amber-600" : "text-green-600"}`}>{peca.quantidade}</div>
                          <div className="text-xs text-muted-foreground">un. estoque</div>
                        </div>
                        <div className="flex gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-green-600 hover:text-green-700 hover:bg-green-50" onClick={() => handleShare(peca)} title="Compartilhar">
                            <Share2 className="w-3.5 h-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => { setEditingId(peca.id); setShowAdd(false); }}>
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500 hover:text-red-600 hover:bg-red-50" onClick={() => setDeletingId(peca.id)}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      {expandedId === peca.id && (
                        <div className="flex flex-col gap-2">
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              disabled={peca.quantidade === 0 || venderMutation.isPending}
                              onClick={(e) => {
                                e.stopPropagation();
                                setVenderDialogPeca(peca);
                                setFiadoStep("parcial");
                                setFiadoNome("");
                                setFiadoTipo(setor === "lojista" ? "lojista" : "cliente");
                                setTemDesconto(false);
                                setValorDesconto("");
                                setParcialValorPago(peca.valor);
                                setParcialQuitacaoComDesconto(false);
                                setParcialDataPrevista("");
                                setParcialMisto(false);
                                setParcialForma("dinheiro");
                                setParcialSplits([]);
                                setParcialSplitValor("");
                              }}
                              className="flex-1 h-11 text-xs font-semibold bg-green-600 hover:bg-green-700 text-white disabled:opacity-40"
                            >
                              <ShoppingBag className="w-3.5 h-3.5 mr-1.5" />
                              {peca.quantidade === 0 ? "Esgotado" : "Vendido (-1 un.)"}
                            </Button>
                            <Button
                              size="sm"
                              disabled={peca.quantidade === 0 || esperaMutation.isPending}
                              onClick={(e) => {
                                e.stopPropagation();
                                esperaMutation.mutate({ pecaId: peca.id });
                              }}
                              className="flex-1 h-11 text-[10px] leading-tight font-semibold bg-amber-500 hover:bg-amber-600 text-white disabled:opacity-40"
                              title="Colocar em modo espera para receber depois"
                            >
                              <Timer className="w-3.5 h-3.5 mr-1.5 shrink-0" />
                              <span>
                                MODO ESPERA
                                <span className="block font-normal">receber depois</span>
                              </span>
                            </Button>
                          </div>
                          <Button
                            size="sm"
                            disabled={peca.quantidade === 0 || usoProprioMutation.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              setVenderDialogPeca(peca);
                              setFiadoStep("uso_proprio");
                            }}
                            className="w-full h-9 text-xs font-semibold bg-slate-700 hover:bg-slate-800 text-white disabled:opacity-40"
                          >
                            <Package className="w-3.5 h-3.5 mr-1.5" />
                            USO PRÓPRIO
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={peca.quantidade === 0 || addGarantiaMutation.isPending}
                            onClick={(e) => { e.stopPropagation(); setGarantiaDialogPeca(peca); setGarantiaMotivo(""); setGarantiaLojista(""); setGarantiaOutros(false); }}
                            className="w-full h-8 text-xs font-semibold border-amber-400 text-amber-700 hover:bg-amber-50 disabled:opacity-40"
                          >
                            <ShieldAlert className="w-3.5 h-3.5 mr-1.5" />
                            Garantia (peça com defeito)
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={adicionarAoPedidoMutation.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              adicionarAoPedidoMutation.mutate(peca);
                            }}
                            className="w-full h-8 text-xs font-semibold border-indigo-300 text-indigo-700 hover:bg-indigo-50"
                            data-testid={`button-adicionar-pedido-${peca.id}`}
                          >
                            <ShoppingCart className="w-3.5 h-3.5 mr-1.5" />
                            Adicionar aos pedidos (+1)
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {/* ── ABA GARANTIAS ──────────────────────────────────────────────────── */}
        {aba === "garantias" && (
          <>
            <div className="px-4 pt-3 pb-2 shrink-0 space-y-2">
              <div className="flex justify-between items-center">
                <p className="text-xs text-muted-foreground">
                  {garantias.length === 0 ? "Nenhuma devolução registrada" : `${garantias.length} registro${garantias.length > 1 ? "s" : ""} · ${pendentes.length} pendente${pendentes.length !== 1 ? "s" : ""}`}
                </p>
                <Button size="sm" onClick={() => setShowGarantiaForm(true)} className="bg-amber-600 hover:bg-amber-700 text-white">
                  <Plus className="w-4 h-4 mr-1" /> Registrar
                </Button>
              </div>
              {showGarantiaForm && (
                <GarantiaForm onSave={(data) => addGarantiaMutation.mutate(data)} onCancel={() => setShowGarantiaForm(false)} loading={addGarantiaMutation.isPending} />
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {garantiasLoading && <div className="text-center py-8 text-muted-foreground text-sm">Carregando...</div>}
              {!garantiasLoading && garantias.length === 0 && (
                <div className="text-center py-10 text-muted-foreground text-sm">
                  <ShieldAlert className="w-8 h-8 mx-auto mb-2 text-amber-400" />
                  Nenhuma peça em garantia.<br />
                  <span className="text-xs">Quando uma peça vier com defeito, use o botão<br />"Garantia" direto no card da peça.</span>
                </div>
              )}
              {garantias.map((g) => (
                <div key={g.id}>
                  {deletingGarantiaId === g.id ? (
                    <div className="border border-red-200 bg-red-50 rounded-xl p-3 flex items-center justify-between gap-3">
                      <span className="text-sm text-red-700">Remover este registro?</span>
                      <div className="flex gap-2 shrink-0">
                        <Button size="sm" variant="ghost" onClick={() => setDeletingGarantiaId(null)}>Não</Button>
                        <Button size="sm" variant="destructive" onClick={() => deleteGarantiaMutation.mutate(g.id)} disabled={deleteGarantiaMutation.isPending}>
                          {deleteGarantiaMutation.isPending ? "..." : "Sim"}
                        </Button>
                      </div>
                    </div>
                  ) : garantiaTrocadoId === g.id ? (
                    <div className="border border-green-200 bg-green-50 rounded-xl p-3 space-y-2">
                      <p className="text-sm font-semibold text-green-800">Peça foi trocada/resolvida?</p>
                      {g.pecaId && <p className="text-xs text-green-700">Devolver ao estoque?</p>}
                      <div className="flex gap-2">
                        <Button size="sm" variant="ghost" className="flex-1" onClick={() => setGarantiaTrocadoId(null)}>Cancelar</Button>
                        {g.pecaId && (
                          <Button size="sm" className="flex-1 bg-green-600 hover:bg-green-700 text-white text-xs"
                            disabled={updateStatusMutation.isPending}
                            onClick={() => { updateStatusMutation.mutate({ id: g.id, status: "trocado", devolverEstoque: true }); setGarantiaTrocadoId(null); }}>
                            <RefreshCw className="w-3 h-3 mr-1" /> +1 Estoque
                          </Button>
                        )}
                        <Button size="sm" variant="outline" className="flex-1 border-green-300 text-green-700 text-xs"
                          disabled={updateStatusMutation.isPending}
                          onClick={() => { updateStatusMutation.mutate({ id: g.id, status: "trocado" }); setGarantiaTrocadoId(null); }}>
                          Só marcar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="border rounded-xl p-3 bg-white space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-sm truncate">{g.modelo}</div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-medium">{g.qualidade}</span>
                            {g.valor && <span className="text-xs font-bold text-amber-700">{formatMoney(g.valor)}</span>}
                            <span className="text-xs text-muted-foreground">Lojista: <strong>{g.lojista}</strong></span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <StatusBadge status={g.status} />
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500 hover:text-red-600 hover:bg-red-50" onClick={() => setDeletingGarantiaId(g.id)}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground bg-muted/50 rounded-lg px-3 py-2 italic">"{g.motivo}"</p>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-muted-foreground">{formatDate(g.createdAt)}</span>
                        {g.status === "pendente" && (
                          <div className="flex gap-1.5">
                            <Button size="sm" variant="outline" className="h-7 text-xs text-green-700 border-green-300 hover:bg-green-50"
                              onClick={() => setGarantiaTrocadoId(g.id)} disabled={updateStatusMutation.isPending}>
                              <RefreshCw className="w-3 h-3 mr-1" /> Trocado
                            </Button>
                            <Button size="sm" variant="outline" className="h-7 text-xs text-red-600 border-red-300 hover:bg-red-50"
                              onClick={() => updateStatusMutation.mutate({ id: g.id, status: "recusado" })} disabled={updateStatusMutation.isPending}>
                              <XCircle className="w-3 h-3 mr-1" /> Recusar
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {/* ── ABA DEVOLUÇÕES ─────────────────────────────────────────────── */}
        {aba === "devolucoes" && (
          <>
            <div className="px-4 pt-3 pb-2 shrink-0">
              <p className="text-xs text-muted-foreground">
                {devolucoes.length === 0 ? "Nenhuma devolução registrada" : `${devolucoes.length} peça${devolucoes.length > 1 ? "s" : ""} devolvida${devolucoes.length > 1 ? "s" : ""} ao fornecedor`}
              </p>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {devolucoesLoading && <div className="text-center py-8 text-muted-foreground text-sm">Carregando...</div>}
              {!devolucoesLoading && devolucoes.length === 0 && (
                <div className="text-center py-10 text-muted-foreground text-sm">
                  <Undo2 className="w-8 h-8 mx-auto mb-2 text-orange-300" />
                  Nenhuma devolução ainda.<br />
                  <span className="text-xs">Quando devolver uma peça ao fornecedor,<br />ela aparece aqui.</span>
                </div>
              )}
              {devolucoes.map((d) => (
                <div key={d.id}>
                  {deletingDevolucaoId === d.id ? (
                    <div className="border border-red-200 bg-red-50 rounded-xl p-3 flex items-center justify-between gap-3">
                      <span className="text-sm text-red-700">Remover este registro?</span>
                      <div className="flex gap-2 shrink-0">
                        <Button size="sm" variant="ghost" onClick={() => setDeletingDevolucaoId(null)}>Não</Button>
                        <Button size="sm" variant="destructive" onClick={() => deleteDevolucaoMutation.mutate(d.id)} disabled={deleteDevolucaoMutation.isPending}>
                          {deleteDevolucaoMutation.isPending ? "..." : "Sim"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="border rounded-xl p-3 bg-white space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-sm truncate">{d.modelo}</div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-medium">{d.qualidade}</span>
                            {d.valor && <span className="text-xs font-bold text-slate-700">{formatMoney(d.valor)}</span>}
                          </div>
                        </div>
                        <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500 hover:text-red-600 hover:bg-red-50 shrink-0" onClick={() => setDeletingDevolucaoId(d.id)}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Undo2 className="w-3 h-3 text-orange-500" />
                          <span>Fornecedor: <strong className="text-orange-700">{d.fornecedor}</strong></span>
                        </div>
                        <span className="text-xs text-muted-foreground">{formatDate(d.createdAt)}</span>
                      </div>
                      {d.valorCusto && (
                        <div className="text-xs text-muted-foreground">
                          Custo: {formatMoney(d.valorCusto)}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {/* ── ABA HISTÓRICO ──────────────────────────────────────────────── */}
        {aba === "historico" && (
          <>
            <div className="px-4 pt-3 pb-2 shrink-0 space-y-3">
              {/* Filtros de período */}
              <div className="flex gap-1.5">
                {(["dia", "semana", "mes"] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPeriodo(p)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-all ${periodo === p ? "bg-green-600 text-white border-green-600" : "bg-white text-muted-foreground border-border hover:border-green-400"}`}
                  >
                    {p === "dia" ? "Hoje" : p === "semana" ? "Semana" : "Mês"}
                  </button>
                ))}
              </div>

              {/* Card de resumo */}
              {vendasData && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-center">
                    <div className="text-2xl font-bold text-green-700">{vendasData.quantidade}</div>
                    <div className="text-xs text-green-600 font-medium">
                      {vendasData.quantidade === 1 ? "peça vendida" : "peças vendidas"}
                    </div>
                  </div>
                  <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-center">
                    <div className="text-2xl font-bold text-green-700">
                      {vendasData.total.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
                    </div>
                    <div className="text-xs text-green-600 font-medium">em vendas</div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {vendasLoading && <div className="text-center py-8 text-muted-foreground text-sm">Carregando...</div>}
              {!vendasLoading && vendasData?.vendas.length === 0 && (
                <div className="text-center py-10 text-muted-foreground text-sm">
                  <ShoppingBag className="w-8 h-8 mx-auto mb-3 opacity-20" />
                  <p className="font-medium">Nenhuma venda {periodo === "dia" ? "hoje" : periodo === "semana" ? "esta semana" : "este mês"}</p>
                </div>
              )}
              {vendasData?.vendas.map((v) => {
                const hora = new Date(v.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
                const dia = new Date(v.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
                const usoProprio = v.tipo === "uso_proprio";
                const reembolsada = v.tipo === "reembolsada";
                const valorFmt = parseFloat(v.valor.replace(",", ".")).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
                const isConfirming = deletingVendaId === v.id;
                return (
                  <div key={v.id} className={`border rounded-xl px-3 py-2.5 flex flex-wrap items-center gap-3 ${isConfirming ? "bg-red-50 border-red-200" : reembolsada ? "bg-red-50/60 border-red-200" : usoProprio ? "bg-amber-50 border-amber-200" : "bg-white"}`}>
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${usoProprio ? "bg-amber-100" : reembolsada ? "bg-red-100" : "bg-green-100"}`}>
                      {usoProprio ? <Package className="w-4 h-4 text-amber-700" /> : reembolsada ? <Undo2 className="w-4 h-4 text-red-600" /> : <ShoppingBag className="w-4 h-4 text-green-600" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-sm truncate">{v.modelo}</div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${usoProprio ? "bg-amber-200 text-amber-900" : reembolsada ? "bg-red-200 text-red-900" : "bg-primary/10 text-primary"}`}>
                          {usoProprio ? "Uso próprio" : reembolsada ? "Reembolsada" : v.qualidade}
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className={`font-bold text-sm ${usoProprio ? "text-amber-700" : reembolsada ? "text-red-700 line-through" : "text-green-600"}`}>{usoProprio ? `Custo ${valorFmt}` : valorFmt}</div>
                      <div className="text-xs text-muted-foreground">
                        Compra: {periodo === "dia" ? `${dia} ${hora}` : `${dia} ${hora}`}
                      </div>
                      {reembolsada && v.reembolsoAt && (
                        <div className="text-[10px] font-semibold text-red-600">
                          Reembolso: {new Date(v.reembolsoAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                        </div>
                      )}
                    </div>
                    {isConfirming ? (
                      <div className="flex gap-1 shrink-0">
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setDeletingVendaId(null)}>Não</Button>
                        <Button size="sm" variant="destructive" className="h-7 px-2 text-xs" disabled={deleteVendaMutation.isPending} onClick={() => deleteVendaMutation.mutate(v.id)}>
                          {deleteVendaMutation.isPending ? "..." : "Sim"}
                        </Button>
                      </div>
                    ) : (
                      reembolsada ? (
                        <span className="text-[10px] font-semibold text-red-600">Estornada</span>
                      ) : usoProprio ? (
                        <Button size="icon" variant="ghost" className="h-7 w-7 text-red-500 hover:text-red-600 hover:bg-red-50 shrink-0" onClick={() => setDeletingVendaId(v.id)} title="Apagar uso próprio">
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      ) : (
                        <span className="text-[10px] font-medium text-muted-foreground">
                          Reembolso pelo Caixa
                        </span>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* ── ABA A RECEBER ──────────────────────────────────────────────── */}
        {aba === "receber" && (
          <>
            <div className="px-4 pt-3 pb-2 shrink-0 space-y-2">
              <div className="rounded-xl border bg-orange-50 border-orange-200 px-3 py-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wide text-orange-700">Total a receber</div>
                <div className="text-2xl font-extrabold text-orange-800 leading-tight">{fmtBRL(totalAReceber)}</div>
                <div className="text-[10px] text-orange-700/70">
                  {contasAbertas.length} {contasAbertas.length === 1 ? "conta aberta" : "contas abertas"} · Adicione peça fiada na aba Peças ou um serviço aqui embaixo
                </div>
              </div>
              <p className="text-[10px] text-slate-400 italic leading-snug px-0.5">
                🗑️ Notas <b>quitadas</b> com mais de 60 dias são apagadas automaticamente. As em aberto nunca são apagadas.
              </p>
              {!showNovoServico ? (
                <Button
                  size="sm"
                  className="w-full h-9 bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                  onClick={() => { setShowNovoServico(true); setServNome(""); setServDescricao(""); setServValor(""); setServTipo(setor === "lojista" ? "lojista" : "cliente"); }}
                >
                  <Plus className="w-4 h-4 mr-1.5" /> Adicionar serviço fiado (ex: conta Google)
                </Button>
              ) : (
                <div className="bg-white border border-orange-200 rounded-xl p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-bold text-orange-800">Novo serviço fiado</div>
                    <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setShowNovoServico(false)}><X className="w-4 h-4" /></button>
                  </div>
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => setServTipo("cliente")} className={`flex-1 h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 ${servTipo === "cliente" ? "bg-purple-600 text-white" : "bg-gray-100 text-gray-600"}`}>
                      <User className="w-3.5 h-3.5" /> Cliente
                    </button>
                    <button type="button" onClick={() => setServTipo("lojista")} className={`flex-1 h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 ${servTipo === "lojista" ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-600"}`}>
                      <Store className="w-3.5 h-3.5" /> Lojista
                    </button>
                  </div>
                  <Input
                    placeholder="Nome do devedor"
                    value={servNome}
                    onChange={(e) => setServNome(e.target.value)}
                    list="servico-nomes"
                    className="h-9 text-sm"
                  />
                  <datalist id="servico-nomes">
                     {[...new Set(contas.filter((c) => c.conta.closedAt === null && c.saldo > 0).map((c) => c.conta.nome))].map((n) => (
                       <option key={n} value={n} />
                     ))}
                   </datalist>
                  {contaExataServ && (
                    <div className="rounded-lg bg-green-50 border border-green-200 px-2.5 py-2 text-[11px] text-green-800">
                      ✅ Vai somar na conta aberta de <b>{contaExataServ.conta.nome}</b> (saldo atual {fmtBRL(contaExataServ.saldo)}). Tudo numa nota só.
                    </div>
                  )}
                  {contasSugeridasServ.map((conta) => (
                     <button
                       key={conta.conta.id}
                       type="button"
                       onClick={() => {
                         setServNome(conta.conta.nome);
                         setServTipo(conta.conta.tipo === "lojista" ? "lojista" : "cliente");
                       }}
                       className="w-full text-left rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-2 text-[11px] text-amber-900 hover:bg-amber-100"
                     >
                       💡 Usar <b>{conta.conta.nome}</b> ({conta.conta.tipo === "lojista" ? "Lojista" : "Cliente"}) — já deve {fmtBRL(conta.saldo)}. Toque para juntar nesta conta.
                     </button>
                   ))}
                  <div className="relative">
                      <Input
                        placeholder="Serviço ou peça (ex: Tela G24)"
                        value={servDescricao}
                        onChange={(e) => { setServDescricao(e.target.value); setServPecaSel(null); }}
                        className="h-9 text-sm"
                      />
                      {servPecaSugestoes.length > 0 && (
                        <div className="absolute z-50 left-0 right-0 mt-1 bg-white border rounded-lg shadow-lg overflow-hidden">
                          {servPecaSugestoes.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              disabled={p.quantidade === 0}
                              onClick={() => {
                                setServPecaSel(p);
                                setServDescricao(`${p.modelo} (${p.qualidade})`);
                                setServValor(p.valor);
                              }}
                              className="w-full text-left px-3 py-2 hover:bg-slate-50 flex items-center justify-between gap-2 disabled:opacity-50"
                            >
                              <span className="text-xs font-medium">{p.modelo} <span className="text-muted-foreground">({p.qualidade})</span></span>
                              <span className={`text-[11px] font-semibold shrink-0 ${p.quantidade === 0 ? "text-red-500" : "text-emerald-600"}`}>
                                {p.quantidade === 0 ? "Esgotado" : `${p.quantidade} no estoque`}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {servPecaSel && (
                      <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] text-emerald-800 flex items-center justify-between gap-2">
                        <span>📦 Peça do estoque: <b>{servPecaSel.modelo}</b> — vai dar baixa de 1 un. (restam {servPecaSel.quantidade})</span>
                        <button type="button" className="text-emerald-700 underline shrink-0" onClick={() => { setServPecaSel(null); setServDescricao(""); setServValor(""); }}>tirar</button>
                      </div>
                    )}
                  <Input
                    type="text"
                    inputMode="decimal"
                    placeholder="Valor (ex: 50,00)"
                    value={servValor}
                    onChange={(e) => setServValor(e.target.value)}
                    className="h-9 text-sm"
                  />
                  <div>
                    <label className="text-[10px] text-muted-foreground font-medium">Previsão de recebimento (opcional)</label>
                    <Input type="date" value={servData} onChange={(e) => setServData(e.target.value)} className="h-9 text-sm mt-0.5" />
                  </div>
                  <Button
                    size="sm"
                    className="w-full h-9 bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                    disabled={!servNome.trim() || !servDescricao.trim() || !servValor.trim() || novoServicoMutation.isPending || venderMutation.isPending}
                    onClick={() => {
                        if (servPecaSel) {
                          venderMutation.mutate(
                            { id: servPecaSel.id, fiado: true, nomeDevedor: contaExataServ ? contaExataServ.conta.nome : servNome.trim(), tipoDevedor: contaExataServ ? (contaExataServ.conta.tipo === "lojista" ? "lojista" : "cliente") : servTipo, valorCustom: servValor.trim() },
                            { onSuccess: () => { setShowNovoServico(false); setServNome(""); setServDescricao(""); setServValor(""); setServJuro(""); setServData(""); setServPecaSel(null); } },
                          );
                        } else {
                          novoServicoMutation.mutate({ nome: contaExataServ ? contaExataServ.conta.nome : servNome.trim(), tipo: contaExataServ ? (contaExataServ.conta.tipo === "lojista" ? "lojista" : "cliente") : servTipo, descricao: servDescricao.trim(), valor: servValor.trim(), dataRecebimento: servData || undefined });
                        }
                      }}
                  >
                    <Check className="w-4 h-4 mr-1.5" /> {novoServicoMutation.isPending || venderMutation.isPending ? "Salvando..." : "Lançar no A Receber"}
                  </Button>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {contasLoading && <div className="text-center py-8 text-muted-foreground text-sm">Carregando...</div>}
              {!contasLoading && contas.length === 0 && (
                <div className="text-center py-10 text-muted-foreground text-sm">
                  <HandCoins className="w-8 h-8 mx-auto mb-3 opacity-20" />
                  <p className="font-medium">Nenhuma conta a receber</p>
                  <p className="text-xs mt-1">Use o botão "Adicionar serviço fiado" acima, ou venda uma peça como FIADO na aba Peças.</p>
                </div>
              )}
              {contas.map((c) => {
                const aberta = c.conta.closedAt === null && c.saldo > 0;
                const expanded = expandedContaId === c.conta.id;
                const isPagando = pagandoContaId === c.conta.id;
                const isDeleting = deletingContaId === c.conta.id;
                const pagamentoTotalNum = parsePtBR(pagamentoValor);
                const pagamentoSplitTotal = pagamentoMistoSplits.reduce((total, split) => total + parsePtBR(split.valor), 0);
                const pagamentoRestante = pagamentoTotalNum - pagamentoSplitTotal;
                const pagamentoMistoPronto = pagamentoMisto && pagamentoMistoSplits.length > 0 && Math.abs(pagamentoRestante) < 0.01;
                return (
                  <div key={c.conta.id} className={`border rounded-xl overflow-hidden ${aberta ? "bg-white border-orange-200" : "bg-gray-50 border-gray-200 opacity-70"}`}>
                    <button
                      type="button"
                      onClick={() => setExpandedContaId(expanded ? null : c.conta.id)}
                      aria-expanded={expanded}
                      aria-controls={`conta-itens-${c.conta.id}`}
                      className="w-full px-3 py-2.5 flex items-center gap-3 text-left"
                    >
                      <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${c.conta.tipo === "lojista" ? "bg-blue-100 text-blue-600" : "bg-purple-100 text-purple-600"}`}>
                        {c.conta.tipo === "lojista" ? <Store className="w-4 h-4" /> : <User className="w-4 h-4" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-bold text-sm truncate">{c.conta.nome}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {c.itens.length} {c.itens.length === 1 ? "item" : "itens"} · {c.conta.tipo === "lojista" ? "Lojista" : "Cliente"}
                          {!aberta && " · ✓ Quitada"}
                        </div>
                        {!aberta && c.conta.closedAt && (() => {
                          const exp = new Date(c.conta.closedAt!);
                          exp.setDate(exp.getDate() + 60);
                          return (
                            <div className="text-[9px] text-slate-400 mt-0.5">
                              Apaga em {exp.toLocaleDateString("pt-BR")}
                            </div>
                          );
                        })()}
                      </div>
                      <div className="text-right shrink-0">
                        <div className={`font-extrabold text-base ${aberta ? "text-orange-700" : "text-green-700"}`}>{fmtBRL(c.saldo)}</div>
                        {c.totalPago > 0 && <div className="text-[10px] text-muted-foreground">Pago: {fmtBRL(c.totalPago)}</div>}
                      </div>
                      <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${expanded ? "rotate-180" : ""}`} />
                    </button>
                    {expanded && (
                      <div id={`conta-itens-${c.conta.id}`} className="border-t bg-gray-50 px-3 py-2.5 space-y-2.5">
                        {/* Botões de ação */}
                        {aberta && !isPagando && !isDeleting && addItemContaId !== c.conta.id && (
                          <div className="flex gap-2">
                            <Button size="sm" className="flex-1 h-8 bg-green-600 hover:bg-green-700 text-white text-xs font-semibold" onClick={() => { setPagandoContaId(c.conta.id); setPagamentoValor(""); setPagamentoForma("dinheiro"); setPagamentoMisto(false); setPagamentoMistoSplits([]); setPagamentoMistoForma("dinheiro"); setPagamentoMistoValor(""); }}>
                              <Wallet className="w-3.5 h-3.5 mr-1.5" /> AV (Receber)
                            </Button>
                            <Button size="sm" variant="outline" className="h-8 text-xs text-orange-600 border-orange-200 hover:bg-orange-50" onClick={() => { setAddItemContaId(c.conta.id); setItemDescricao(""); setItemValor(""); setItemPecaSel(null); }}>
                              <Plus className="w-3.5 h-3.5 mr-1" /> Serviço
                            </Button>
                            <Button size="sm" variant="outline" className="h-8 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={() => setDeletingContaId(c.conta.id)}>
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        )}

                        {/* Form adicionar serviço/item à conta */}
                        {addItemContaId === c.conta.id && (() => {
                          const pecasDoTipo = c.conta.tipo === "lojista" ? pecasLojistaAll : pecasClienteAll;
                          const sugestoes = !itemPecaSel && itemDescricao.trim().length >= 2
                            ? pecasDoTipo.filter((p) =>
                                p.quantidade > 0 &&
                                p.modelo.toLowerCase().includes(itemDescricao.toLowerCase().trim())
                              ).slice(0, 6)
                            : [];
                          return (
                          <div className="bg-white border border-orange-200 rounded-lg p-2.5 space-y-2">
                            <div className="text-xs font-semibold text-orange-800">Adicionar serviço à conta de {c.conta.nome}</div>
                            <div className="relative">
                              <Input
                                type="text"
                                placeholder="Serviço (ex: Remoção de conta Google)"
                                value={itemDescricao}
                                onChange={(e) => { setItemDescricao(e.target.value); setItemPecaSel(null); }}
                                className="h-9 text-sm"
                                autoFocus
                              />
                              {sugestoes.length > 0 && (
                                <div className="absolute z-50 left-0 right-0 top-full mt-0.5 bg-white border border-orange-200 rounded-lg shadow-lg overflow-hidden">
                                  {sugestoes.map((p) => (
                                    <button
                                      key={p.id}
                                      type="button"
                                      className="w-full text-left px-3 py-2 hover:bg-orange-50 border-b border-orange-100 last:border-0"
                                      onMouseDown={(e) => {
                                        e.preventDefault();
                                        setItemPecaSel(p);
                                        setItemDescricao(`${p.modelo} (${p.qualidade})`);
                                        setItemValor(p.valor);
                                      }}
                                    >
                                      <div className="text-xs font-semibold text-gray-800 truncate">{p.modelo}</div>
                                      <div className="text-[10px] text-muted-foreground">{p.qualidade} · {p.quantidade} un. · {p.valor}</div>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            {itemPecaSel && (
                              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] text-emerald-800 flex items-center justify-between gap-2">
                                <span>📦 <b>{itemPecaSel.modelo}</b> — vai baixar 1 un. do estoque e do gêmeo</span>
                                <button type="button" className="underline shrink-0" onClick={() => { setItemPecaSel(null); setItemDescricao(""); setItemValor(""); }}>tirar</button>
                              </div>
                            )}
                            <div className="flex gap-2">
                              <Input
                                type="text"
                                inputMode="decimal"
                                placeholder="Valor (ex: 50,00)"
                                value={itemValor}
                                onChange={(e) => setItemValor(e.target.value)}
                                className="h-9 text-sm flex-1"
                              />
                              <Button size="sm" className="h-9 bg-orange-600 hover:bg-orange-700 text-white" disabled={!itemDescricao.trim() || !itemValor.trim() || addItemMutation.isPending} onClick={() => {
                                addItemMutation.mutate({ contaId: c.conta.id, descricao: itemDescricao.trim(), valor: itemValor.trim(), formaPagamento: itemForma, dataRecebimento: itemData || undefined, pecaId: itemPecaSel?.id });
                              }}>
                                <Check className="w-4 h-4" />
                              </Button>
                              <Button size="sm" variant="ghost" className="h-9" onClick={() => { setAddItemContaId(null); setItemDescricao(""); setItemValor(""); setItemJuro(""); setItemForma("fiado"); setItemData(""); setItemPecaSel(null); }}>
                                <X className="w-4 h-4" />
                              </Button>
                            </div>
                            <div>
                              <label className="text-[10px] text-muted-foreground font-medium">Previsão de recebimento (opcional)</label>
                              <Input type="date" value={itemData} onChange={e => setItemData(e.target.value)} className="h-8 text-xs mt-0.5" />
                            </div>
                          </div>
                          );
                        })()}
                        {!aberta && !isDeleting && (
                          <Button size="sm" variant="outline" className="w-full h-8 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={() => setDeletingContaId(c.conta.id)}>
                            <Trash2 className="w-3.5 h-3.5 mr-1.5" /> Apagar conta quitada
                          </Button>
                        )}

                        {/* Compartilhar extrato no WhatsApp */}
                        {!isPagando && !isDeleting && addItemContaId !== c.conta.id && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="w-full h-8 text-xs text-green-700 border-green-300 hover:bg-green-50 font-semibold"
                            disabled={generatingShare}
                            onClick={() => handleShareExtrato(c)}
                          >
                            <Share2 className="w-3.5 h-3.5 mr-1.5" /> {generatingShare ? "Gerando..." : "Compartilhar no WhatsApp"}
                          </Button>
                        )}

                        {/* Form de pagamento */}
                        {isPagando && (
                          <div className="bg-white border border-green-200 rounded-lg p-2.5 space-y-2">
                            <div className="text-xs font-semibold text-green-800">Quanto recebeu agora? (Saldo: {fmtBRL(c.saldo)})</div>
                            <div className="flex gap-2">
                              <Input
                                type="text"
                                inputMode="decimal"
                                placeholder="Ex: 100"
                                value={pagamentoValor}
                                onChange={(e) => setPagamentoValor(e.target.value)}
                                className="h-9 text-sm"
                                autoFocus
                              />
                              <Button size="sm" className="h-9 bg-green-600 hover:bg-green-700 text-white" disabled={!pagamentoValor || pagarMutation.isPending || (pagamentoMisto && !pagamentoMistoPronto)} onClick={() => pagarMutation.mutate({ contaId: c.conta.id, valor: pagamentoValor, formaPagamento: pagamentoMisto ? undefined : pagamentoForma, splits: pagamentoMisto ? pagamentoMistoSplits : undefined })}>
                                <Check className="w-4 h-4" />
                              </Button>
                              <Button size="sm" variant="ghost" className="h-9" onClick={() => { setPagandoContaId(null); setPagamentoValor(""); setPagamentoForma("dinheiro"); setPagamentoMisto(false); setPagamentoMistoSplits([]); setPagamentoMistoForma("dinheiro"); setPagamentoMistoValor(""); }}>
                                <X className="w-4 h-4" />
                              </Button>
                            </div>
                            <div className="flex gap-1">
                              <button type="button" onClick={() => setPagamentoValor(String(c.saldo))} className="text-[10px] text-green-700 hover:underline font-medium">
                                Receber tudo ({fmtBRL(c.saldo)})
                              </button>
                            </div>
                            <div>
                              <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-1">Recebeu como?</div>
                              <div className="grid grid-cols-3 gap-1">
                                {(["dinheiro", "pix", "debito", "credito_1x", "credito_2x", "credito_3x"] as FormaPagamento[]).map((f) => {
                                  const ativo = pagamentoForma === f;
                                  const semTaxa = f === "dinheiro" || f === "pix";
                                  const short =
                                    f === "dinheiro" ? "Dinheiro"
                                    : f === "pix" ? "PIX"
                                    : f === "debito" ? "Débito"
                                    : f === "credito_1x" ? "Créd 1x"
                                    : f === "credito_2x" ? "Créd 2x"
                                    : "Créd 3x";
                                  return (
                                    <button
                                      key={f}
                                      type="button"
                                      onClick={() => { setPagamentoForma(f); setPagamentoMisto(false); }}
                                      className={`rounded-lg border py-1.5 text-[10px] font-semibold transition-colors ${
                                        ativo
                                          ? semTaxa
                                            ? "bg-emerald-600 text-white border-emerald-600"
                                            : "bg-blue-600 text-white border-blue-600"
                                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                                      }`}
                                    >
                                      {short}
                                    </button>
                                  );
                                })}
                                <button
                                  type="button"
                                  onClick={() => { setPagamentoMisto(true); setPagamentoMistoSplits([]); setPagamentoMistoForma("dinheiro"); setPagamentoMistoValor(""); if (!pagamentoValor) setPagamentoValor(String(c.saldo)); }}
                                  className={`col-span-3 rounded-lg border py-1.5 text-[10px] font-semibold transition-colors ${pagamentoMisto ? "bg-violet-600 text-white border-violet-600" : "bg-white text-violet-700 border-violet-200 hover:bg-violet-50"}`}
                                >
                                  Misto — dividir o recebimento
                                </button>
                              </div>
                              {pagamentoMisto && (
                                <div className="mt-2 rounded-lg border border-violet-200 bg-violet-50/60 p-2 space-y-2">
                                  <div className="text-[10px] font-semibold text-violet-800">Informe quanto recebeu de cada jeito</div>
                                  {pagamentoMistoSplits.map((split, index) => (
                                    <div key={`${split.forma}-${index}`} className="flex items-center gap-2 rounded-md bg-white border border-violet-100 px-2 py-1.5 text-[10px]">
                                      <span className="flex-1 font-semibold text-violet-800">
                                        {split.forma === "dinheiro" ? "Dinheiro" : split.forma === "pix" ? "PIX" : split.forma === "debito" ? "Débito" : split.forma === "credito_1x" ? "Créd 1x" : split.forma === "credito_2x" ? "Créd 2x" : "Créd 3x"}
                                      </span>
                                      <span className="font-bold text-violet-700">{formatMoney(split.valor)}</span>
                                      <button type="button" onClick={() => setPagamentoMistoSplits((prev) => prev.filter((_, splitIndex) => splitIndex !== index))}>
                                        <X className="w-3 h-3 text-red-400 hover:text-red-600" />
                                      </button>
                                    </div>
                                  ))}
                                  <div className="flex gap-1">
                                    <select
                                      value={pagamentoMistoForma}
                                      onChange={(e) => setPagamentoMistoForma(e.target.value)}
                                      className="h-8 flex-1 rounded-md border border-violet-200 bg-white px-2 text-[10px] text-slate-700"
                                    >
                                      <option value="dinheiro">Dinheiro</option>
                                      <option value="pix">PIX</option>
                                      <option value="debito">Débito</option>
                                      <option value="credito_1x">Créd 1x</option>
                                      <option value="credito_2x">Créd 2x</option>
                                      <option value="credito_3x">Créd 3x</option>
                                    </select>
                                    <Input
                                      type="text"
                                      inputMode="decimal"
                                      placeholder="Valor"
                                      value={pagamentoMistoValor}
                                      onChange={(e) => setPagamentoMistoValor(e.target.value)}
                                      className="h-8 w-24 text-xs"
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="h-8 bg-violet-600 hover:bg-violet-700 text-white"
                                      disabled={pagamentoTotalNum <= 0 || parsePtBR(pagamentoMistoValor) <= 0 || parsePtBR(pagamentoMistoValor) > pagamentoRestante + 0.01}
                                      onClick={() => {
                                        setPagamentoMistoSplits((prev) => [...prev, { forma: pagamentoMistoForma, valor: pagamentoMistoValor.trim() }]);
                                        setPagamentoMistoValor("");
                                      }}
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </Button>
                                  </div>
                                  <div className={`text-center text-[10px] font-semibold rounded-md py-1 ${pagamentoMistoPronto ? "bg-emerald-100 text-emerald-700" : pagamentoRestante >= 0 ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700"}`}>
                                    {pagamentoTotalNum <= 0
                                      ? "Informe primeiro o valor total recebido acima"
                                      : pagamentoMistoPronto
                                        ? "✓ Total confere — pode confirmar"
                                        : pagamentoRestante >= 0
                                          ? `Falta: ${formatMoney(String(pagamentoRestante.toFixed(2).replace(".", ",")))}`
                                          : `Excesso: ${formatMoney(String(Math.abs(pagamentoRestante).toFixed(2).replace(".", ",")))}`}
                                  </div>
                                </div>
                              )}
                              {pagamentoForma === "pix" && (
                                <p className="mt-1 text-[10px] text-emerald-700">PIX — sem taxa, entra na gaveta.</p>
                              )}
                              {isCartaoForma(pagamentoForma) && pagamentoValor && (
                                <p className="mt-1 text-[10px] text-blue-700">
                                  Cartão {TAXAS_CARTAO[pagamentoForma].toLocaleString("pt-BR")}% — você recebe {fmtBRL(liquidoCartao(Number(String(pagamentoValor).replace(",", ".")) || 0, pagamentoForma))} (a taxa é por sua conta).
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Confirmação de apagar conta */}
                        {isDeleting && (
                          <div className="bg-red-50 border border-red-200 rounded-lg p-2.5 space-y-2">
                            <div className="text-xs font-semibold text-red-800">Apagar a conta inteira de {c.conta.nome}?</div>
                            <div className="flex gap-2">
                              <Button size="sm" variant="ghost" className="flex-1 h-8" onClick={() => setDeletingContaId(null)}>Não</Button>
                              <Button size="sm" variant="destructive" className="flex-1 h-8" disabled={apagarContaMutation.isPending} onClick={() => apagarContaMutation.mutate(c.conta.id)}>
                                {apagarContaMutation.isPending ? "..." : "Sim, apagar"}
                              </Button>
                            </div>
                          </div>
                        )}

                        {/* Itens */}
                        {c.itens.length > 0 && (
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-1">Itens</div>
                            <div className="space-y-1">
                              {c.itens.map((item) => {
                                const dia = new Date(item.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
                                const hora = new Date(item.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
                                const formaLabel = item.formaPagamento
                                  ? item.formaPagamento === "fiado" ? "Fiado"
                                  : item.formaPagamento === "pix" ? "PIX"
                                  : item.formaPagamento === "dinheiro" ? "Dinheiro"
                                  : item.formaPagamento === "debito" ? "Débito"
                                  : item.formaPagamento === "credito_1x" ? "Créd 1x"
                                  : item.formaPagamento === "credito_2x" ? "Créd 2x"
                                  : item.formaPagamento === "credito_3x" ? "Créd 3x"
                                  : item.formaPagamento
                                  : null;
                                const prevReceb = item.dataRecebimento
                                  ? new Date(item.dataRecebimento).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "America/Sao_Paulo" })
                                  : null;
                                const isDel = deletingItemId === item.id;
                                const isReturning = returningItemId === item.id;
                                const dataDevolucao = item.devolvidaAt
                                  ? new Date(item.devolvidaAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })
                                  : null;
                                const canReturn = Boolean(item.vendaId) && !item.devolvidaAt && c.conta.closedAt === null;
                                return (
                                  <div key={item.id} className={`flex flex-wrap items-center gap-2 px-2 py-1.5 rounded text-xs ${isDel ? "bg-red-50" : isReturning ? "bg-amber-50" : "bg-white"}`}>
                                    <div className="flex-1 min-w-0">
                                      <div className="font-semibold truncate">{item.modelo}{item.devolvidaAt ? " — Devolvida" : ""}</div>
                                      <div className="text-[10px] text-muted-foreground">
                                        {item.qualidade} · {dia} às {hora}{dataDevolucao ? ` · Devolvida em ${dataDevolucao}` : ""}{formaLabel ? <span className="font-semibold text-orange-600"> · {formaLabel}</span> : ""}
                                        {prevReceb && <span className="text-amber-600 font-semibold"> · Receber: {prevReceb}</span>}
                                      </div>
                                    </div>
                                    <div className="font-bold text-orange-700">{formatMoney(item.valor)}</div>
                                    {isReturning ? (
                                      <div className="w-full flex items-center justify-between gap-2 border-t border-amber-200 pt-1.5">
                                        <span className="text-[10px] text-amber-800">Devolver ao estoque e manter no histórico como devolvida?</span>
                                        <div className="flex gap-1 shrink-0">
                                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setReturningItemId(null)}>Cancelar</Button>
                                          <Button size="sm" className="h-7 px-2 text-xs bg-amber-600 hover:bg-amber-700 text-white" disabled={devolverItemMutation.isPending} onClick={() => devolverItemMutation.mutate(item.id)}>
                                            {devolverItemMutation.isPending ? "..." : "Confirmar devolução"}
                                          </Button>
                                        </div>
                                      </div>
                                    ) : isDel ? (
                                      <div className="w-full flex items-center justify-between gap-2 border-t border-red-200 pt-1.5">
                                        <span className="text-[10px] text-red-800">
                                          {item.devolvidaAt
                                            ? "Remover do histórico? Estoque e Caixa não serão alterados."
                                            : "Apagar este item e os lançamentos vinculados?"}
                                        </span>
                                        <div className="flex gap-0.5 shrink-0">
                                          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Cancelar remoção" onClick={() => setDeletingItemId(null)}><X className="w-3 h-3" /></Button>
                                          <Button size="icon" variant="destructive" className="h-7 w-7" aria-label="Confirmar remoção" disabled={apagarItemMutation.isPending} onClick={() => apagarItemMutation.mutate(item.id)}><Check className="w-3 h-3" /></Button>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-1">
                                        {canReturn && (
                                          <Button size="sm" variant="outline" className="h-7 px-2 text-[10px] text-amber-700 border-amber-300 hover:bg-amber-50" onClick={() => setReturningItemId(item.id)}>
                                            <Undo2 className="w-3 h-3 mr-1" /> Devolver
                                          </Button>
                                        )}
                                        {(!item.vendaId || item.devolvidaAt) && (
                                          <button type="button" onClick={() => setDeletingItemId(item.id)} className="text-red-400 hover:text-red-600 p-0.5" aria-label="Remover item da conta">
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Pagamentos */}
                        {c.pagamentos.length > 0 && (
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-1">Pagamentos (AV)</div>
                            <div className="space-y-1">
                              {c.pagamentos.map((p) => {
                                const dia = new Date(p.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
                                const hora = new Date(p.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
                                const pagFormaLabel = p.formaPagamento
                                  ? p.formaPagamento === "pix" ? "PIX"
                                  : p.formaPagamento === "dinheiro" ? "Dinheiro"
                                  : p.formaPagamento === "debito" ? "Débito"
                                  : p.formaPagamento === "credito_1x" ? "Créd 1x"
                                  : p.formaPagamento === "credito_2x" ? "Créd 2x"
                                  : p.formaPagamento === "credito_3x" ? "Créd 3x"
                                  : p.formaPagamento
                                  : null;
                                const isDel = deletingPagamentoId === p.id;
                                return (
                                  <div key={p.id} className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs ${isDel ? "bg-red-50" : "bg-green-50 border border-green-100"}`}>
                                    <DollarSign className="w-3.5 h-3.5 text-green-600 shrink-0" />
                                    <div className="flex-1 text-[10px] text-muted-foreground">
                                      {dia} às {hora}{pagFormaLabel ? <span className="font-semibold text-green-700"> · {pagFormaLabel}</span> : ""}
                                    </div>
                                    <div className="font-bold text-green-700">{formatMoney(p.valor)}</div>
                                    {isDel ? (
                                      <div className="flex gap-0.5">
                                        <Button size="icon" variant="ghost" className="h-6 w-6 text-xs" onClick={() => setDeletingPagamentoId(null)}><X className="w-3 h-3" /></Button>
                                        <Button size="icon" variant="destructive" className="h-6 w-6" disabled={apagarPagamentoMutation.isPending} onClick={() => apagarPagamentoMutation.mutate(p.id)}><Check className="w-3 h-3" /></Button>
                                      </div>
                                    ) : (
                                      <button type="button" onClick={() => setDeletingPagamentoId(p.id)} className="text-red-400 hover:text-red-600 p-0.5">
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* ── ABA PEDIDOS ────────────────────────────────────────────────── */}
        {aba === "pedidos" && (
          <PedidosTab open={open} />
        )}

        {/* ── ABA A CAMINHO (ENCOMENDAS) ─────────────────────────────── */}
        {aba === "encomendas" && (
          <EncomendasTab open={open} />
        )}

        {/* ── ABA ESPERA ──────────────────────────────────────────────────────── */}
        {(aba === "espera" || (soloTab && initialTab === "espera")) && (
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
            <div className="text-xs text-muted-foreground leading-tight">
              Itens separados para o cliente — sem pagamento ainda. Quando ele pagar, toque aqui para registrar.
            </div>

            {esperaItems.filter(e => e.status === "aguardando").length === 0 && (
              <div className="text-center py-12 text-muted-foreground text-sm">
                <Timer className="w-8 h-8 mx-auto mb-3 opacity-30" />
                <p className="font-medium">Nenhum item em espera</p>
                <p className="text-xs mt-1 opacity-70">Use "Modo Espera" ao vender uma peça.</p>
              </div>
            )}

            {esperaItems.filter(e => e.status === "aguardando").map((item) => {
              const isPagando = esperaPagandoId === item.id;
              const valorBaseEspera = parsePtBR(item.valor);
              const descontoEspera = esperaTemDesconto ? parsePtBR(esperaValorDesconto) : 0;
              const descontoEsperaValido = descontoEspera > 0 && descontoEspera < valorBaseEspera;
              const valorEsperaFinal = descontoEsperaValido
                ? valorBaseEspera - descontoEspera
                : valorBaseEspera;
              const valorEsperaCustom = descontoEsperaValido
                ? valorEsperaFinal.toFixed(2).replace(".", ",")
                : undefined;
              return (
                <div key={item.id} className="rounded-xl border bg-amber-50 border-amber-200 overflow-hidden">
                  {/* Header do item */}
                  <div className="flex items-start justify-between gap-2 px-3 py-2.5">
                    <div>
                      <div className="font-bold text-sm text-slate-800">{item.modelo}</div>
                      <div className="text-xs text-muted-foreground">{item.qualidade} · {formatMoney(item.valor)}</div>
                      {item.observacao && (
                        <div className="text-xs text-amber-700 mt-0.5">📝 {item.observacao}</div>
                      )}
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {new Date(item.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </div>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      {!isPagando && (
                        <>
                          <Button
                            size="sm"
                            onClick={() => {
                              setEsperaPagandoId(item.id);
                              setEsperaFiadoStep("choose");
                              setEsperaTemDesconto(false);
                              setEsperaValorDesconto("");
                            }}
                            className="h-8 bg-green-600 hover:bg-green-700 text-white text-xs px-3"
                          >
                            Receber
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 w-8 p-0 text-red-400 hover:text-red-600 hover:bg-red-50"
                            disabled={esperaCancelarMutation.isPending}
                            onClick={() => esperaCancelarMutation.mutate(item.id)}
                          >
                            <X className="w-4 h-4" />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Painel de pagamento inline */}
                  {isPagando && (
                    <div className="border-t border-amber-200 bg-white px-3 py-3 space-y-2.5">
                      {(() => {
                        const valorBase = parsePtBR(item.valor);
                        const desconto = esperaTemDesconto ? parsePtBR(esperaValorDesconto) : 0;
                        const descontoValido = desconto > 0 && desconto < valorBase;
                        const valorFinal = descontoValido ? valorBase - desconto : valorBase;
                        const valorFinalTexto = valorFinal.toFixed(2).replace(".", ",");
                        return (
                          <div className="space-y-1.5 border-b border-slate-100 pb-2">
                            <label className="flex items-center gap-2 cursor-pointer select-none text-sm text-slate-700">
                              <input
                                type="checkbox"
                                checked={esperaTemDesconto}
                                onChange={(e) => {
                                  setEsperaTemDesconto(e.target.checked);
                                  if (!e.target.checked) setEsperaValorDesconto("");
                                }}
                                className="h-4 w-4 accent-amber-600"
                              />
                              Tem desconto?
                            </label>
                            {esperaTemDesconto && (
                              <div className="space-y-1.5">
                                <Input
                                  type="text"
                                  inputMode="decimal"
                                  placeholder="Valor do desconto (R$)"
                                  value={esperaValorDesconto}
                                  onChange={(e) => setEsperaValorDesconto(e.target.value)}
                                  className="h-9 text-sm"
                                  autoFocus
                                />
                                {descontoValido && (
                                  <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs flex items-center gap-1.5 flex-wrap">
                                    <span className="line-through text-slate-400">{formatMoney(item.valor)}</span>
                                    <span className="text-amber-600">−{formatMoney(esperaValorDesconto)}</span>
                                    <span className="text-slate-500">=</span>
                                    <span className="font-bold text-green-700">{formatMoney(valorFinalTexto)}</span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      {esperaFiadoStep === "choose" && (
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-muted-foreground">Recebeu como?</div>
                          <div className="grid grid-cols-2 gap-2">
                            <Button className="h-14 flex flex-col items-center justify-center bg-green-600 hover:bg-green-700 text-white gap-0.5"
                              onClick={() => setEsperaFiadoStep("avista")}>
                              <DollarSign className="w-4 h-4" /><span className="font-bold text-xs">À VISTA</span>
                            </Button>
                            <Button className="h-14 flex flex-col items-center justify-center bg-blue-600 hover:bg-blue-700 text-white gap-0.5"
                              onClick={() => setEsperaFiadoStep("cartao")}>
                              <CreditCard className="w-4 h-4" /><span className="font-bold text-xs">CARTÃO</span>
                            </Button>
                            <Button className="h-11 flex items-center justify-center bg-violet-600 hover:bg-violet-700 text-white gap-1.5"
                              onClick={() => { setEsperaMistoSplits([]); setEsperaMistoForma("dinheiro"); setEsperaMistoValor(""); setEsperaFiadoStep("misto"); }}>
                              <Shuffle className="w-4 h-4" /><span className="font-bold text-xs">MISTO</span>
                            </Button>
                            <Button className="h-11 flex items-center justify-center bg-orange-500 hover:bg-orange-600 text-white gap-1.5"
                              onClick={() => setEsperaFiadoStep("fiado")}>
                              <BookOpen className="w-4 h-4" /><span className="font-bold text-xs">FIADO</span>
                            </Button>
                          </div>
                          <Button variant="ghost" className="w-full text-xs" onClick={() => setEsperaPagandoId(null)}>Cancelar</Button>
                        </div>
                      )}

                      {esperaFiadoStep === "avista" && (
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-muted-foreground">Recebeu em?</div>
                          <div className="grid grid-cols-2 gap-2">
                            <Button className="h-12 flex flex-col items-center justify-center bg-green-600 hover:bg-green-700 text-white gap-0.5"
                              disabled={esperaPagarMutation.isPending}
                              onClick={() => esperaPagarMutation.mutate({ id: item.id, formaPagamento: "dinheiro", valorCustom: valorEsperaCustom })}>
                              <DollarSign className="w-4 h-4" /><span className="font-bold text-xs">DINHEIRO</span>
                            </Button>
                            <Button className="h-12 flex flex-col items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white gap-0.5"
                              disabled={esperaPagarMutation.isPending}
                              onClick={() => esperaPagarMutation.mutate({ id: item.id, formaPagamento: "pix", valorCustom: valorEsperaCustom })}>
                              <Wallet className="w-4 h-4" /><span className="font-bold text-xs">PIX</span>
                            </Button>
                          </div>
                          <Button variant="ghost" className="w-full text-xs" onClick={() => setEsperaFiadoStep("choose")}>Voltar</Button>
                        </div>
                      )}

                      {esperaFiadoStep === "cartao" && (() => {
                        const bruto = valorEsperaFinal;
                        const opcoes: Array<{ forma: "debito"|"credito_1x"|"credito_2x"|"credito_3x"; label: string }> = [
                          { forma: "debito",      label: "Débito" },
                          { forma: "credito_1x",  label: "Crédito 1x" },
                          { forma: "credito_2x",  label: "Crédito 2x" },
                          { forma: "credito_3x",  label: "Crédito 3x" },
                        ];
                        return (
                          <div className="space-y-2">
                            <div className="text-xs font-semibold text-muted-foreground">Cartão — escolha o tipo</div>
                            <div className="flex flex-col gap-1.5">
                              {opcoes.map(({ forma, label }) => {
                                const taxa = TAXAS_CARTAO[forma];
                                const liquido = liquidoCartao(bruto, forma);
                                return (
                                  <Button key={forma}
                                    className="h-auto py-2 px-3 flex items-center justify-between bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg"
                                    disabled={esperaPagarMutation.isPending}
                                    onClick={() => esperaPagarMutation.mutate({ id: item.id, formaPagamento: forma, valorCustom: valorEsperaCustom })}>
                                    <div className="flex items-center gap-2">
                                      <CreditCard className="w-4 h-4 shrink-0" />
                                      <span className="font-bold text-xs">{label}</span>
                                    </div>
                                    <div className="text-right">
                                      <div className="text-[10px] opacity-80">taxa {taxa.toLocaleString("pt-BR")}%</div>
                                      <div className="text-xs font-semibold">→ {fmtBRL(liquido)}</div>
                                    </div>
                                  </Button>
                                );
                              })}
                            </div>
                            <Button variant="ghost" className="w-full text-xs" onClick={() => setEsperaFiadoStep("choose")}>Voltar</Button>
                          </div>
                        );
                      })()}

                      {esperaFiadoStep === "fiado" && (
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-muted-foreground">Fiado — nome do cliente</div>
                          <Input
                            placeholder="Nome do cliente..."
                            value={esperaFiadoNome}
                            onChange={e => setEsperaFiadoNome(e.target.value)}
                            className="h-9 text-sm"
                            autoFocus
                          />
                          <div className="flex gap-2">
                            <Button size="sm" variant={esperaFiadoTipo === "cliente" ? "default" : "outline"} className="flex-1 text-xs h-8"
                              onClick={() => setEsperaFiadoTipo("cliente")}>Cliente</Button>
                            <Button size="sm" variant={esperaFiadoTipo === "lojista" ? "default" : "outline"} className="flex-1 text-xs h-8"
                              onClick={() => setEsperaFiadoTipo("lojista")}>Lojista</Button>
                          </div>
                          <div>
                            <label className="text-[10px] text-muted-foreground font-medium">Previsão de recebimento (opcional)</label>
                            <Input type="date" value={esperaFiadoData} onChange={e => setEsperaFiadoData(e.target.value)} className="h-9 text-sm mt-0.5" />
                          </div>
                          <Button
                            className="w-full bg-orange-500 hover:bg-orange-600 text-white text-xs"
                            disabled={esperaPagarMutation.isPending || esperaFiadoNome.trim().length < 2}
                            onClick={() => esperaPagarMutation.mutate({ id: item.id, fiado: true, nomeDevedor: esperaFiadoNome.trim(), tipoDevedor: esperaFiadoTipo, dataRecebimento: esperaFiadoData || undefined, valorCustom: valorEsperaCustom })}>
                            📒 Registrar fiado
                          </Button>
                          <Button variant="ghost" className="w-full text-xs" onClick={() => setEsperaFiadoStep("cartao")}>Voltar</Button>
                        </div>
                      )}

                      {esperaFiadoStep === "misto" && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-muted-foreground">Pagamento misto</span>
                            <span className="font-bold">{fmtBRL(valorEsperaFinal)}</span>
                          </div>
                          {esperaMistoSplits.map((s, i) => (
                            <div key={i} className="flex gap-1.5 text-xs items-center">
                              <span className="text-slate-500 w-16 shrink-0">{LABELS_FORMA[s.forma as FormaPagamento] ?? s.forma}</span>
                              <span className="font-semibold">{formatMoney(s.valor)}</span>
                              <button type="button" className="ml-auto text-red-400" onClick={() => setEsperaMistoSplits(p => p.filter((_, j) => j !== i))}>
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                          <div className="flex gap-1.5">
                            <select value={esperaMistoForma} onChange={e => setEsperaMistoForma(e.target.value)}
                              className="h-8 flex-1 rounded border border-slate-200 text-xs px-1">
                              {["dinheiro","pix","debito","credito_1x","credito_2x","credito_3x"].map(f => (
                                <option key={f} value={f}>{LABELS_FORMA[f as FormaPagamento] ?? f}</option>
                              ))}
                            </select>
                            <Input inputMode="decimal" placeholder="R$" value={esperaMistoValor}
                              onChange={e => setEsperaMistoValor(e.target.value)}
                              className="h-8 w-24 text-xs" />
                            <Button size="sm" className="h-8 px-2 text-xs" type="button"
                              onClick={() => { if (esperaMistoValor.trim()) { setEsperaMistoSplits(p => [...p, { forma: esperaMistoForma, valor: esperaMistoValor.trim() }]); setEsperaMistoValor(""); } }}>
                              +
                            </Button>
                          </div>
                          <Button className="w-full bg-violet-600 hover:bg-violet-700 text-white text-xs"
                            disabled={esperaPagarMutation.isPending || esperaMistoSplits.length === 0}
                            onClick={() => esperaPagarMutation.mutate({ id: item.id, splits: esperaMistoSplits, valorCustom: valorEsperaCustom })}>
                            Confirmar misto
                          </Button>
                          <Button variant="ghost" className="w-full text-xs" onClick={() => setEsperaFiadoStep("choose")}>Voltar</Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ── Diálogo Garantia (peça com defeito) ─────────────────────── */}
        {garantiaDialogPeca && (
          <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center p-4" onClick={() => !addGarantiaMutation.isPending && setGarantiaDialogPeca(null)}>
            <div className="bg-white rounded-2xl w-full max-w-sm p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center">
                    <ShieldAlert className="w-5 h-5 text-amber-600" />
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Registrar em Garantia</div>
                    <div className="font-bold text-base">{garantiaDialogPeca.modelo}</div>
                    <div className="text-xs text-muted-foreground">{garantiaDialogPeca.qualidade} · {formatMoney(garantiaDialogPeca.valor)}</div>
                  </div>
                </div>
                <button type="button" className="text-muted-foreground hover:text-foreground p-1" onClick={() => setGarantiaDialogPeca(null)} disabled={addGarantiaMutation.isPending}>
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 space-y-1">
                <p className="font-medium">A peça vai sair do estoque (-1 un.) e ficar em garantia pendente.</p>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1">Fornecedor</label>
                  <div className="flex flex-wrap gap-2">
                    {FORNECEDORES.filter((f) => f !== "OUTROS").map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => { setGarantiaLojista(f); setGarantiaOutros(false); }}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                          garantiaLojista === f && !garantiaOutros
                            ? "bg-amber-600 text-white border-amber-600"
                            : "bg-white text-slate-700 border-slate-300 hover:border-amber-400 hover:text-amber-700"
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => { setGarantiaOutros(true); setGarantiaLojista(""); }}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                        garantiaOutros
                          ? "bg-amber-600 text-white border-amber-600"
                          : "bg-white text-slate-700 border-slate-300 hover:border-amber-400 hover:text-amber-700"
                      }`}
                    >
                      Outros
                    </button>
                  </div>
                  {garantiaOutros && (
                    <Input
                      placeholder="Nome do fornecedor..."
                      value={garantiaLojista}
                      onChange={(e) => setGarantiaLojista(e.target.value)}
                      className="h-9 text-sm mt-2"
                      autoFocus
                    />
                  )}
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1">Problema / Motivo</label>
                  <textarea
                    placeholder="Ex: tela com mancha, não acende, touch não funciona..."
                    value={garantiaMotivo}
                    onChange={e => setGarantiaMotivo(e.target.value)}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm resize-none h-20 outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setGarantiaDialogPeca(null)} disabled={addGarantiaMutation.isPending}>
                  Cancelar
                </Button>
                <Button
                  className="flex-1 bg-amber-600 hover:bg-amber-700 text-white"
                  disabled={addGarantiaMutation.isPending || !garantiaLojista.trim() || !garantiaMotivo.trim()}
                  onClick={() => addGarantiaMutation.mutate({
                    pecaId: garantiaDialogPeca.id,
                    modelo: garantiaDialogPeca.modelo,
                    qualidade: garantiaDialogPeca.qualidade,
                    valor: garantiaDialogPeca.valor,
                    lojista: garantiaLojista.trim(),
                    motivo: garantiaMotivo.trim(),
                  })}
                >
                  <ShieldAlert className="w-4 h-4 mr-1.5" />
                  {addGarantiaMutation.isPending ? "Registrando..." : "Registrar"}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── Diálogo Devolução ao Fornecedor ─────────────────────────── */}
        {devolverDialogPeca && (
          <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center p-4" onClick={() => !devolverMutation.isPending && setDevolverDialogPeca(null)}>
            <div className="bg-white rounded-2xl w-full max-w-sm p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-10 h-10 rounded-full bg-orange-100 flex items-center justify-center">
                    <Undo2 className="w-5 h-5 text-orange-600" />
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Devolver ao fornecedor</div>
                    <div className="font-bold text-base">{devolverDialogPeca.modelo}</div>
                  </div>
                </div>
                <button type="button" className="text-muted-foreground hover:text-foreground p-1" onClick={() => setDevolverDialogPeca(null)} disabled={devolverMutation.isPending}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1">Nome do Fornecedor</label>
                  <Input
                    placeholder="Ex: Aliexpress, Fornecedor SP, João..."
                    value={devolverFornecedor}
                    onChange={e => setDevolverFornecedor(e.target.value)}
                    className="h-9 text-sm"
                    autoFocus
                  />
                </div>
                <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-xs text-orange-900 space-y-1">
                  <p className="font-medium">Ao confirmar:</p>
                  <ul className="space-y-0.5 pl-3 list-disc text-orange-800/90">
                    <li>Estoque diminui 1 unidade</li>
                    <li>Peça fica registrada em <strong>Devoluções</strong></li>
                    <li>Custo: {devolverDialogPeca.valorCusto ? formatMoney(devolverDialogPeca.valorCusto) : "—"} · Venda: {formatMoney(devolverDialogPeca.valor)}</li>
                  </ul>
                </div>
              </div>

              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => { setDevolverDialogPeca(null); setDevolverFornecedor(""); }} disabled={devolverMutation.isPending}>
                  Cancelar
                </Button>
                <Button
                  className="flex-1 bg-orange-600 hover:bg-orange-700 text-white"
                  onClick={() => devolverMutation.mutate({ id: devolverDialogPeca.id, fornecedor: devolverFornecedor })}
                  disabled={devolverMutation.isPending || !devolverFornecedor.trim()}
                >
                  <Undo2 className="w-4 h-4 mr-1.5" />
                  {devolverMutation.isPending ? "Devolvendo..." : "Confirmar devolução"}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── Diálogo À VISTA / FIADO ──────────────────────────────────── */}
        {venderDialogPeca && (
          <Dialog
            open
            onOpenChange={(aberto) => {
              if (!aberto && !venderMutation.isPending) setVenderDialogPeca(null);
            }}
          >
             <DialogContent
               ref={venderDialogScrollRef}
               className="fixed left-0 top-0 z-[80] block box-border w-full min-w-0 max-w-full h-[100dvh] max-h-[100dvh] translate-x-0 translate-y-0 rounded-none border-0 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-3 [-webkit-overflow-scrolling:touch] [&>button]:hidden sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-sm sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:p-4"
             >
               <DialogTitle className="sr-only">Registrar venda da peça</DialogTitle>
               <DialogDescription className="sr-only">
                 Informe o pagamento recebido e, se necessário, o saldo que ficará a receber.
               </DialogDescription>
              {/* Cabeçalho — preço limpo, sem edição inline */}
               <div className="sticky top-0 z-20 -mx-4 -mt-4 flex items-start justify-between gap-2 border-b bg-white px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-3 sm:static sm:mx-0 sm:mt-0 sm:border-0 sm:p-0">
                <div className="flex-1 min-w-0">
                  <div className="text-xs text-muted-foreground">Vendendo</div>
                  <div className="font-bold text-base truncate">{venderDialogPeca.modelo}</div>
                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                    <span className="text-xs text-muted-foreground">{venderDialogPeca.qualidade}</span>
                    <span className="text-sm font-bold">{formatMoney(venderDialogPeca.valor)}</span>
                  </div>
                </div>
                <button type="button" className="text-muted-foreground hover:text-foreground p-1 shrink-0" onClick={() => setVenderDialogPeca(null)} disabled={venderMutation.isPending}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              {fiadoStep === "choose" && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Button
                    className="h-16 flex flex-col items-center justify-center bg-green-600 hover:bg-green-700 text-white gap-0.5"
                    disabled={venderMutation.isPending}
                    onClick={() => setFiadoStep("avista")}
                  >
                    <DollarSign className="w-5 h-5" />
                    <span className="font-bold text-xs">À VISTA</span>
                  </Button>
                  <Button
                    className="h-16 flex flex-col items-center justify-center bg-blue-600 hover:bg-blue-700 text-white gap-0.5"
                    disabled={venderMutation.isPending}
                    onClick={() => setFiadoStep("cartao")}
                  >
                    <CreditCard className="w-5 h-5" />
                    <span className="font-bold text-xs">CARTÃO</span>
                  </Button>
                  <Button
                    className="h-16 flex flex-col items-center justify-center bg-orange-500 hover:bg-orange-600 text-white gap-0.5"
                    disabled={venderMutation.isPending}
                    onClick={() => {
                      setFiadoNome("");
                      setFiadoTipo(setor === "lojista" ? "lojista" : "cliente");
                      setParcialDataPrevista("");
                      setParcialQuitacaoComDesconto(false);
                      setFiadoVoltarStep("choose");
                      setFiadoStep("fiado");
                    }}
                  >
                    <HandCoins className="w-5 h-5" />
                    <span className="font-bold text-xs">FIADO</span>
                    <span className="text-[10px]">lançar em A Receber</span>
                  </Button>
                  <Button
                    className="h-16 flex flex-col items-center justify-center bg-violet-600 hover:bg-violet-700 text-white gap-0.5"
                    disabled={venderMutation.isPending}
                    onClick={() => {
                      setParcialValorPago("");
                      setParcialDataPrevista("");
                      setParcialMisto(false);
                      setParcialForma("dinheiro");
                      setParcialSplits([]);
                      setParcialSplitValor("");
                      setFiadoNome("");
                      setFiadoTipo("cliente");
                      setFiadoStep("parcial");
                    }}
                  >
                    <HandCoins className="w-5 h-5" />
                    <span className="font-bold text-xs">PARCIAL</span>
                    <span className="text-[10px]">parte paga, parte a receber</span>
                  </Button>
                  <Button
                    className="h-16 flex flex-col items-center justify-center bg-violet-600 hover:bg-violet-700 text-white gap-0.5"
                    disabled={venderMutation.isPending}
                    onClick={() => { setMistoSplits([]); setMistoForma("dinheiro"); setMistoValor(""); setFiadoStep("misto"); }}
                  >
                    <Shuffle className="w-5 h-5" />
                    <span className="font-bold text-xs">MISTO</span>
                  </Button>
                  <Button
                    className="col-span-2 h-12 flex items-center justify-center bg-amber-500 hover:bg-amber-600 text-white gap-2"
                    disabled={venderMutation.isPending || esperaMutation.isPending}
                    onClick={() => esperaMutation.mutate({ pecaId: venderDialogPeca!.id })}
                  >
                    <Timer className="w-5 h-5" />
                    <span className="font-bold text-sm">MODO ESPERA — receber depois</span>
                  </Button>
                  <Button
                    className="col-span-2 h-12 flex items-center justify-center bg-slate-700 hover:bg-slate-800 text-white gap-2"
                    disabled={venderMutation.isPending || usoProprioMutation.isPending}
                    onClick={() => setFiadoStep("uso_proprio")}
                  >
                    <Package className="w-5 h-5" />
                    <span className="font-bold text-sm">USO PRÓPRIO</span>
                  </Button>
                </div>
              )}

              {fiadoStep === "uso_proprio" && (
                <div className="space-y-3 pt-1">
                  <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900 space-y-1">
                    <div className="font-bold">Uso próprio da loja</div>
                    <div>Baixa 1 unidade do estoque e registra uma saída no caixa pelo custo.</div>
                    <div className="font-semibold">Custo: {venderDialogPeca.valorCusto ? formatMoney(venderDialogPeca.valorCusto) : "não cadastrado"}</div>
                  </div>
                  {!venderDialogPeca.valorCusto || parsePtBR(venderDialogPeca.valorCusto) <= 0 ? (
                    <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      Cadastre o valor de custo desta peça antes de usar esta opção.
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        className="h-14 bg-green-600 hover:bg-green-700 text-white"
                        disabled={usoProprioMutation.isPending}
                        onClick={() => usoProprioMutation.mutate({ id: venderDialogPeca.id, formaPagamento: "dinheiro" })}
                      >
                        <DollarSign className="w-4 h-4 mr-1.5" /> Dinheiro
                      </Button>
                      <Button
                        className="h-14 bg-emerald-600 hover:bg-emerald-700 text-white"
                        disabled={usoProprioMutation.isPending}
                        onClick={() => usoProprioMutation.mutate({ id: venderDialogPeca.id, formaPagamento: "pix" })}
                      >
                        <Wallet className="w-4 h-4 mr-1.5" /> PIX
                      </Button>
                    </div>
                  )}
                  <Button variant="ghost" className="w-full" onClick={() => setFiadoStep("choose")} disabled={usoProprioMutation.isPending}>Voltar</Button>
                </div>
              )}

              {fiadoStep === "avista" && (() => {
                const valorBase = venderDialogPeca.valor;
                const descNum = temDesconto ? parsePtBR(valorDesconto) : 0;
                const validDesc = descNum > 0 && descNum < parsePtBR(valorBase);
                const valorEfNum = validDesc ? parsePtBR(valorBase) - descNum : parsePtBR(valorBase);
                const valorEf = validDesc ? String(valorEfNum.toFixed(2).replace(".", ",")) : valorBase;
                const vc = validDesc ? valorEf : undefined;
                return (
                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-semibold text-muted-foreground">Recebeu como?</div>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      className="h-16 flex flex-col items-center justify-center bg-green-600 hover:bg-green-700 text-white gap-0.5"
                      disabled={venderMutation.isPending}
                      onClick={() => venderMutation.mutate({ id: venderDialogPeca.id, fiado: false, formaPagamento: "dinheiro", valorCustom: vc })}
                    >
                      <DollarSign className="w-5 h-5" />
                      <span className="font-bold text-sm">DINHEIRO</span>
                    </Button>
                    <Button
                      className="h-16 flex flex-col items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white gap-0.5"
                      disabled={venderMutation.isPending}
                      onClick={() => venderMutation.mutate({ id: venderDialogPeca.id, fiado: false, formaPagamento: "pix", valorCustom: vc })}
                    >
                      <Wallet className="w-5 h-5" />
                      <span className="font-bold text-sm">PIX</span>
                    </Button>
                  </div>
                  {/* Desconto opcional */}
                  <div className="space-y-1.5 border-t border-slate-100 pt-2">
                    <label className="flex items-center gap-2 cursor-pointer select-none text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={temDesconto}
                        onChange={(e) => { setTemDesconto(e.target.checked); if (!e.target.checked) setValorDesconto(""); }}
                        className="h-4 w-4 accent-amber-600"
                      />
                      Tem desconto?
                    </label>
                    {temDesconto && (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="Valor do desconto (R$)"
                          value={valorDesconto}
                          onChange={(e) => setValorDesconto(e.target.value)}
                          autoFocus
                          className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                        {validDesc && (
                          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm flex items-center gap-1.5 flex-wrap">
                            <span className="line-through text-slate-400 text-xs">{formatMoney(valorBase)}</span>
                            <span className="text-amber-600">−{formatMoney(valorDesconto)}</span>
                            <span className="text-slate-500">=</span>
                            <span className="font-bold text-green-700">{formatMoney(valorEf)}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] text-emerald-900">
                    Dinheiro e PIX entram na gaveta — sem taxa. Você recebe os <b>{formatMoney(valorEf)}</b> cheios.
                  </div>
                  <Button variant="ghost" className="w-full" onClick={() => setFiadoStep("choose")} disabled={venderMutation.isPending}>Voltar</Button>
                </div>
                );
              })()}

              {fiadoStep === "cartao" && (() => {
                const _vb = venderDialogPeca.valor;
                const _dn = temDesconto ? parsePtBR(valorDesconto) : 0;
                const _vd = _dn > 0 && _dn < parsePtBR(_vb);
                const valorEf = _vd ? String((parsePtBR(_vb) - _dn).toFixed(2).replace(".", ",")) : _vb;
                const vc = _vd ? valorEf : undefined;
                return (
                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-semibold text-muted-foreground">Pagamento no cartão</div>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      className="h-16 flex flex-col items-center justify-center bg-cyan-600 hover:bg-cyan-700 text-white gap-0.5"
                      disabled={venderMutation.isPending}
                      onClick={() => venderMutation.mutate({ id: venderDialogPeca.id, fiado: false, formaPagamento: "debito", valorCustom: vc })}
                    >
                      <CreditCard className="w-5 h-5" />
                      <span className="font-bold text-sm">DÉBITO</span>
                      <span className="text-[10px] opacity-90">taxa {TAXAS_CARTAO.debito.toLocaleString("pt-BR")}%</span>
                    </Button>
                    <Button
                      className="h-16 flex flex-col items-center justify-center bg-indigo-600 hover:bg-indigo-700 text-white gap-0.5"
                      disabled={venderMutation.isPending}
                      onClick={() => setFiadoStep("credito")}
                    >
                      <CreditCard className="w-5 h-5" />
                      <span className="font-bold text-sm">CRÉDITO</span>
                      <span className="text-[10px] opacity-90">1x · 2x · 3x</span>
                    </Button>
                  </div>
                  <div className="rounded-lg bg-cyan-50 border border-cyan-200 px-2.5 py-2 text-[11px] text-cyan-900">
                    No débito você recebe <b>{formatMoney(String(liquidoCartao(parsePtBR(valorEf), "debito")))}</b> (a maquininha desconta {TAXAS_CARTAO.debito.toLocaleString("pt-BR")}%).
                  </div>
                  <Button variant="ghost" className="w-full" onClick={() => setFiadoStep("choose")} disabled={venderMutation.isPending}>Voltar</Button>
                </div>
                );
              })()}

              {fiadoStep === "credito" && (() => {
                const _vb2 = venderDialogPeca.valor;
                const _dn2 = temDesconto ? parsePtBR(valorDesconto) : 0;
                const _vd2 = _dn2 > 0 && _dn2 < parsePtBR(_vb2);
                const valorEf = _vd2 ? String((parsePtBR(_vb2) - _dn2).toFixed(2).replace(".", ",")) : _vb2;
                const vc = _vd2 ? valorEf : undefined;
                return (
                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-semibold text-muted-foreground">Crédito — em quantas vezes?</div>
                  <div className="grid grid-cols-3 gap-2">
                    {(["credito_1x", "credito_2x", "credito_3x"] as FormaCartao[]).map((f) => {
                      const valorNum = parsePtBR(valorEf);
                      const vezes = f === "credito_1x" ? "1x" : f === "credito_2x" ? "2x" : "3x";
                      return (
                        <Button
                          key={f}
                          className="h-20 flex flex-col items-center justify-center bg-indigo-600 hover:bg-indigo-700 text-white gap-0.5"
                          disabled={venderMutation.isPending}
                          onClick={() => venderMutation.mutate({ id: venderDialogPeca.id, fiado: false, formaPagamento: f, valorCustom: vc })}
                        >
                          <span className="font-bold text-base">{vezes}</span>
                          <span className="text-[10px] opacity-90">taxa {TAXAS_CARTAO[f].toLocaleString("pt-BR")}%</span>
                          <span className="text-[10px] opacity-90">recebe {formatMoney(String(liquidoCartao(valorNum, f)))}</span>
                        </Button>
                      );
                    })}
                  </div>
                  <div className="text-[11px] text-muted-foreground text-center">Cliente paga {formatMoney(valorEf)} · a maquininha desconta a taxa.</div>
                  <Button variant="ghost" className="w-full" onClick={() => setFiadoStep("cartao")} disabled={venderMutation.isPending}>Voltar</Button>
                </div>
                );
              })()}

              {fiadoStep === "fiado" && venderDialogPeca && (
                <div className="space-y-3 pt-1">
                  <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-1">
                    <div className="font-bold text-amber-900">Fiado — lançar a venda em A Receber</div>
                    <div className="text-xs text-amber-800">{venderDialogPeca.modelo} · {venderDialogPeca.qualidade}</div>
                    <div className="flex items-center justify-between border-t border-amber-200 pt-2 text-sm">
                      <span className="text-amber-800">Total que ficará pendente</span>
                      <b className="text-amber-950">{formatMoney(venderDialogPeca.valor)}</b>
                    </div>
                    <div className="text-[11px] text-amber-800">Não haverá entrada no Caixa agora. O estoque será baixado e o débito ficará vinculado à pessoa.</div>
                  </div>

                  {renderFiadoDevedor("Quem ficará devendo?")}

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-muted-foreground">Data prevista para receber (opcional)</label>
                    <Input
                      data-testid="input-fiado-data-prevista"
                      type="date"
                      value={parcialDataPrevista}
                      onChange={(e) => setParcialDataPrevista(e.target.value)}
                    />
                  </div>

                  <div className="flex gap-2 pt-1">
                    <Button
                      variant="ghost"
                      className="flex-1"
                      onClick={() => setFiadoStep(fiadoVoltarStep)}
                      disabled={venderMutation.isPending}
                    >
                      Voltar
                    </Button>
                    <Button
                      data-testid="button-confirmar-fiado"
                      className="flex-1 bg-orange-500 hover:bg-orange-600 text-white font-bold"
                      disabled={!fiadoNome.trim() || venderMutation.isPending}
                      onClick={() => venderMutation.mutate({
                        id: venderDialogPeca.id,
                        fiado: true,
                        nomeDevedor: contaExataFiado?.conta.nome ?? fiadoNome.trim(),
                        tipoDevedor: fiadoTipo,
                        dataPrevista: parcialDataPrevista,
                      })}
                    >
                      {venderMutation.isPending ? "Salvando..." : "Confirmar fiado"}
                    </Button>
                  </div>
                </div>
              )}

              {fiadoStep === "misto" && (() => {
                const _vbM = venderDialogPeca.valor;
                const _dnM = temDesconto ? parsePtBR(valorDesconto) : 0;
                const _vdM = _dnM > 0 && _dnM < parsePtBR(_vbM);
                const pecaValorNum = _vdM ? parsePtBR(_vbM) - _dnM : parsePtBR(_vbM);
                const splitTotal = mistoSplits.reduce((s, sp) => s + parsePtBR(sp.valor), 0);
                const restante = pecaValorNum - splitTotal;
                const pronto = Math.abs(restante) < 0.01 && mistoSplits.length > 0;
                const formaLabel = (f: string) =>
                  f === "dinheiro" ? "Dinheiro" : f === "pix" ? "PIX" : f === "debito" ? "Débito"
                  : f === "credito_1x" ? "Créd 1x" : f === "credito_2x" ? "Créd 2x" : f === "credito_3x" ? "Créd 3x" : f;
                const addSplit = () => {
                  const v = parsePtBR(mistoValor);
                  if (v <= 0 || v > restante + 0.01) return;
                  setMistoSplits(prev => [...prev, { forma: mistoForma, valor: mistoValor.trim() }]);
                  setMistoValor("");
                };
                return (
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-muted-foreground">Pagamento misto</span>
                    <span className="font-bold">{formatMoney(String(pecaValorNum.toFixed(2).replace(".", ",")))}</span>
                  </div>

                  {/* Splits adicionados */}
                  {mistoSplits.length > 0 && (
                    <div className="space-y-1">
                      {mistoSplits.map((sp, i) => (
                        <div key={i} className="flex items-center gap-2 px-2 py-1.5 bg-violet-50 border border-violet-200 rounded-lg text-xs">
                          <span className="flex-1 font-semibold text-violet-800">{formaLabel(sp.forma)}</span>
                          <span className="font-bold text-violet-700">{formatMoney(sp.valor)}</span>
                          <button type="button" onClick={() => setMistoSplits(prev => prev.filter((_, j) => j !== i))}>
                            <X className="w-3 h-3 text-red-400 hover:text-red-600" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Falta */}
                  {!pronto && (
                    <div className={`text-center text-xs font-semibold rounded-lg py-1.5 ${restante > 0 ? "bg-amber-50 text-amber-700" : "bg-red-50 text-red-700"}`}>
                      {restante > 0 ? `Falta: ${formatMoney(String(restante.toFixed(2).replace(".", ",")))}` : `Excesso: ${formatMoney(String(Math.abs(restante).toFixed(2).replace(".", ",")))} — remova um split`}
                    </div>
                  )}
                  {pronto && (
                    <div className="text-center text-xs font-semibold rounded-lg py-1.5 bg-green-50 text-green-700">✓ Total confere — pode confirmar!</div>
                  )}

                  {/* Adicionar split */}
                  {!pronto && (
                    <div className="space-y-1.5 rounded-xl border border-violet-100 bg-violet-50/50 p-2">
                      <div className="grid grid-cols-3 gap-1">
                        {(["dinheiro","pix","debito","credito_1x","credito_2x","credito_3x"] as const).map((f) => (
                          <button key={f} type="button" onClick={() => setMistoForma(f)}
                            className={`rounded-lg border py-1 text-[10px] font-semibold transition-colors ${mistoForma === f ? "bg-violet-600 text-white border-violet-600" : "text-gray-600 border-gray-200 hover:border-violet-400 bg-white"}`}>
                            {formaLabel(f)}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder={restante > 0 ? `Valor (máx ${restante.toFixed(2).replace(".",",")})`  : "0,00"}
                          value={mistoValor}
                          onChange={(e) => setMistoValor(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && addSplit()}
                          className="flex-1 h-8 rounded-lg border border-gray-200 px-2 text-xs outline-none focus:border-violet-400"
                        />
                        <Button size="sm" className="h-8 bg-violet-600 hover:bg-violet-700 text-white px-3" onClick={addSplit}
                          disabled={!mistoValor.trim() || parsePtBR(mistoValor) <= 0}>
                          <Plus className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  )}

                  <Button
                    className="w-full bg-violet-600 hover:bg-violet-700 text-white font-bold"
                    disabled={!pronto || venderMutation.isPending}
                    onClick={() => venderMutation.mutate({ id: venderDialogPeca.id, fiado: false, splits: mistoSplits })}
                  >
                    {venderMutation.isPending ? "..." : "Confirmar Venda Mista"}
                  </Button>
                  <Button variant="ghost" className="w-full" onClick={() => setFiadoStep("choose")} disabled={venderMutation.isPending}>Voltar</Button>
                </div>
                );
              })()}

              {fiadoStep === "parcial" && (() => {
                const total = parsePtBR(venderDialogPeca.valor);
                const pago = parsePtBR(parcialValorPago);
                const desconto = parcialQuitacaoComDesconto ? total - pago : 0;
                const receber = parcialQuitacaoComDesconto ? 0 : Math.max(0, total - pago);
                const temSaldo = receber > 0.009;
                const splitTotal = parcialSplits.reduce((s, split) => s + parsePtBR(split.valor), 0);
                // Sem desconto, qualquer valor positivo pode ser o preço negociado.
                // Assim, uma peça cadastrada por R$ 75 pode ser vendida por R$ 85.
                // Quando o valor é menor que o preço, continua sendo venda parcial.
                 const valorValido = parcialQuitacaoComDesconto
                   ? pago > 0 && pago < total
                    : pago > 0;
                const mistoPronto = parcialSplits.length > 0 && Math.abs(splitTotal - pago) < 0.01;
                const formaLabel = (f: string) => LABELS_FORMA[f as FormaPagamento] ?? f;
                const adicionarSplit = () => {
                  const valor = parsePtBR(parcialSplitValor);
                  if (valor > 0 && valor <= pago - splitTotal + 0.01) {
                    setParcialSplits((atual) => [...atual, { forma: parcialSplitForma, valor: parcialSplitValor }]);
                    setParcialSplitValor("");
                  }
                };
                 const confirmar = () => venderMutation.mutate(
                   parcialQuitacaoComDesconto || !temSaldo
                     ? {
                         id: venderDialogPeca.id,
                         fiado: false,
                         valorCustom: parcialQuitacaoComDesconto || pago >= total ? parcialValorPago : venderDialogPeca.valor,
                         formaPagamento: parcialMisto ? undefined : parcialForma,
                         pagamentoMisto: parcialMisto,
                         splits: parcialMisto ? parcialSplits : undefined,
                       }
                     : {
                         id: venderDialogPeca.id,
                         parcial: true,
                         nomeDevedor: fiadoNome.trim(),
                         tipoDevedor: fiadoTipo,
                         valorPago: parcialValorPago,
                         formaPagamento: parcialMisto ? undefined : parcialForma,
                         pagamentoMisto: parcialMisto,
                         splits: parcialMisto ? parcialSplits : undefined,
                         dataPrevista: parcialDataPrevista,
                       },
                 );
                return (
                <div className="space-y-2.5 pt-1">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-xl bg-green-50 border border-green-200 p-2 text-center"><div className="text-[10px] font-bold text-green-700">{parcialQuitacaoComDesconto ? "VALOR FINAL" : "VALOR PAGO"}</div><div className="font-bold text-green-800">{formatMoney(parcialValorPago || "0")}</div></div>
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-2 text-center"><div className="text-[10px] font-bold text-amber-700">A RECEBER</div><div className="font-bold text-amber-800">{formatMoney(String(Math.max(0, receber).toFixed(2)))}</div></div>
                  </div>
                  <div className="text-xs text-muted-foreground">Total da venda: <b className="text-foreground">{formatMoney(venderDialogPeca.valor)}</b></div>
                  <Button
                    type="button"
                    data-testid="button-ir-para-fiado"
                    variant="outline"
                    className="w-full border-orange-300 bg-orange-50 text-orange-900 hover:bg-orange-100"
                    disabled={venderMutation.isPending}
                    onClick={() => {
                      setFiadoNome("");
                      setParcialDataPrevista("");
                      setFiadoVoltarStep("parcial");
                      setFiadoStep("fiado");
                    }}
                  >
                    <HandCoins className="mr-2 h-4 w-4" />
                    FIADO — lançar em A Receber
                  </Button>
                  <label className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 cursor-pointer select-none text-sm text-amber-900">
                    <input
                      type="checkbox"
                      checked={parcialQuitacaoComDesconto}
                      onChange={(e) => {
                        setParcialQuitacaoComDesconto(e.target.checked);
                        setParcialValorPago("");
                        setParcialSplits([]);
                      }}
                      className="h-4 w-4 accent-amber-600"
                    />
                    Cliente vai pagar tudo com desconto
                  </label>
                  <Input
                    inputMode="decimal"
                    placeholder={parcialQuitacaoComDesconto ? "Valor final da venda (ex.: 170,00)" : "Valor pago agora (R$)"}
                    value={parcialValorPago}
                    onChange={(e) => { setParcialValorPago(e.target.value); setParcialSplits([]); }}
                  />
                  {parcialQuitacaoComDesconto && valorValido && (
                    <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-xs text-green-800">
                      Desconto de <b>{formatMoney(String(desconto.toFixed(2)))}</b>. O cliente quita tudo por <b>{formatMoney(parcialValorPago)}</b> e não fica saldo no A Receber.
                    </div>
                  )}
                  {pago === 0 && parcialValorPago.trim() && <div className="text-xs text-amber-700">Para lançar o valor total como débito, escolha a opção FIADO.</div>}
                  {!parcialValorPago.trim() && <div className="text-xs text-amber-700">Para lançar sem receber agora, escolha a opção FIADO.</div>}
                   {!parcialQuitacaoComDesconto && pago > total && (
                     <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-xs text-blue-800">
                       Venda à vista por <b>{formatMoney(parcialValorPago)}</b>. Esse valor será salvo como o preço final, sem nome e sem data de recebimento.
                     </div>
                   )}
                  {!parcialQuitacaoComDesconto && <div>
                     {temSaldo
                       ? renderFiadoDevedor("Quem ficará devendo?")
                       : (
                         <>
                           <label className="text-xs font-semibold text-muted-foreground">Preço da venda para</label>
                           {renderTipoVendaButtons()}
                         </>
                       )}
                   </div>}
                  {!parcialQuitacaoComDesconto && temSaldo && <div className="space-y-1">
                    <label className="text-xs font-semibold text-muted-foreground">Data prevista para receber (opcional)</label>
                    <Input type="date" value={parcialDataPrevista} onChange={(e) => setParcialDataPrevista(e.target.value)} />
                  </div>}
                   <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-muted-foreground">Forma de pagamento</span>
                    <button type="button" className="text-xs font-semibold text-violet-700" onClick={() => { setParcialMisto(!parcialMisto); setParcialSplits([]); }}>{parcialMisto ? "Usar uma forma" : "Pagamento misto"}</button>
                  </div>
                  {!parcialMisto ? (
                    <div className="grid grid-cols-3 gap-1 min-w-0">
                      {(["dinheiro", "pix", "debito", "credito_1x", "credito_2x", "credito_3x"] as const).map((forma) => <button key={forma} type="button" onClick={() => setParcialForma(forma)} className={`h-9 min-w-0 px-1 whitespace-normal leading-tight rounded-lg border text-[10px] font-semibold ${parcialForma === forma ? "bg-violet-600 border-violet-600 text-white" : "bg-white"}`}>{formaLabel(forma)}</button>)}
                    </div>
                  ) : (
                    <div className="space-y-1.5 rounded-xl border border-violet-100 bg-violet-50/50 p-2">
                      {parcialSplits.map((split, index) => <div key={index} className="flex text-xs"><span className="flex-1">{formaLabel(split.forma)} · {formatMoney(split.valor)}</span><button type="button" onClick={() => setParcialSplits((atual) => atual.filter((_, i) => i !== index))}><X className="w-3 h-3 text-red-500" /></button></div>)}
                      <div className="text-[11px] text-violet-700">Splits: {formatMoney(String(splitTotal.toFixed(2)))} de {formatMoney(parcialValorPago || "0")}</div>
                      <div className="grid grid-cols-3 gap-1 min-w-0">{(["dinheiro", "pix", "debito", "credito_1x", "credito_2x", "credito_3x"] as const).map((forma) => <button key={forma} type="button" onClick={() => setParcialSplitForma(forma)} className={`min-w-0 px-1 whitespace-normal leading-tight rounded border py-1 text-[9px] ${parcialSplitForma === forma ? "bg-violet-600 text-white" : "bg-white"}`}>{formaLabel(forma)}</button>)}</div>
                      <div className="flex gap-1"><Input className="h-8 text-xs" inputMode="decimal" placeholder="Valor do split" value={parcialSplitValor} onChange={(e) => setParcialSplitValor(e.target.value)} /><Button size="sm" className="h-8" onClick={adicionarSplit} disabled={!valorValido}><Plus className="w-3 h-3" /></Button></div>
                    </div>
                  )}
                   </>
                  <div className="flex gap-2 pt-1">
                    <Button
                      variant="ghost"
                      className="flex-1"
                      onClick={() => setVenderDialogPeca(null)}
                      disabled={venderMutation.isPending}
                    >
                      Voltar
                    </Button>
                    <Button
                      className="flex-1 bg-orange-500 hover:bg-orange-600 text-white font-bold"
                      disabled={(!parcialQuitacaoComDesconto && temSaldo && !fiadoNome.trim()) || !valorValido || (parcialMisto && !mistoPronto) || venderMutation.isPending}
                      onClick={confirmar}
                    >
                      {venderMutation.isPending ? "..." : parcialQuitacaoComDesconto ? "Confirmar com desconto" : temSaldo ? "Confirmar parcial" : "Confirmar venda"}
                    </Button>
                  </div>
                </div>
                );
              })()}
             </DialogContent>
          </Dialog>
        )}

        {/* Indicador de geração em um diálogo próprio para não ser cortado pelo catálogo. */}
        <Dialog open={generatingShare} onOpenChange={() => {}}>
          <DialogContent className="w-[calc(100vw-2rem)] max-w-sm p-0 border-0 bg-transparent shadow-none [&>button:last-child]:hidden">
            <div className="bg-white rounded-2xl px-6 py-5 flex items-center gap-3 shadow-xl">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-sm font-medium">Gerando imagem...</span>
            </div>
          </DialogContent>
        </Dialog>

        {/* Preview em um diálogo próprio: evita recorte por overflow/transform no iPhone. */}
        <Dialog open={Boolean(sharePreview)} onOpenChange={(next) => { if (!next) closeSharePreview(); }}>
          <DialogContent
            className="w-[calc(100vw-2rem)] max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto p-3 gap-3 rounded-2xl [&>button:last-child]:hidden"
            aria-describedby="share-preview-description"
          >
            <DialogHeader className="space-y-1">
              <DialogTitle className="text-base">Compartilhar imagem</DialogTitle>
              <DialogDescription id="share-preview-description" className="text-sm">
                Confira a imagem antes de enviar.
              </DialogDescription>
            </DialogHeader>
            {sharePreview && (
              <>
                <img src={sharePreview.url} alt={`Prévia da imagem de ${sharePreview.modelo}`} className="w-full max-h-[60dvh] rounded-xl object-contain bg-gray-100" />
                <div className="flex gap-2 shrink-0">
                  <Button type="button" variant="outline" className="min-h-11 flex-1 border-slate-300 bg-white font-semibold text-slate-900 hover:bg-slate-50" onClick={closeSharePreview}>
                    Fechar
                  </Button>
                  <Button type="button" className="min-h-11 flex-1 bg-green-700 font-semibold !text-white hover:bg-green-800" onClick={() => { void confirmShare(); }}>
                  <Share2 className="w-4 h-4 mr-1.5" /> Compartilhar
                  </Button>
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>

        {/* Card oculto para gerar imagem de compartilhamento */}
        {sharingPeca && setor === "lojista" && (
          <div style={{ position: "fixed", left: "-9999px", top: 0 }}>
            <div ref={shareRef} style={{ width: 480, background: "#ffffff", fontFamily: "Inter, sans-serif", padding: 32, borderRadius: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 28, paddingBottom: 16, borderBottom: "2px solid #2563eb" }}>
                <div style={{ width: 44, height: 44, background: "#2563eb", borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  </svg>
                </div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 18, color: "#111827" }}>Ismael Cell</div>
                  <div style={{ fontSize: 13, color: "#6b7280" }}>Preço para Revenda</div>
                </div>
              </div>
              <div style={{ background: "#f0f7ff", borderRadius: 12, padding: "20px 24px", marginBottom: 20 }}>
                <div style={{ fontWeight: 700, fontSize: 22, color: "#111827", marginBottom: 6 }}>{sharingPeca.modelo}</div>
                <div style={{ display: "inline-block", background: "#dbeafe", color: "#1d4ed8", fontSize: 13, fontWeight: 600, padding: "3px 12px", borderRadius: 20 }}>
                  LINHA-{sharingPeca.qualidade.toUpperCase()}
                </div>
              </div>
              <div style={{ textAlign: "center", marginBottom: 24 }}>
                <div style={{ fontSize: 13, color: "#6b7280", marginBottom: 4 }}>Valor</div>
                <div style={{ fontWeight: 800, fontSize: 40, color: "#16a34a", letterSpacing: "-1px" }}>{formatMoney(sharingPeca.valor)}</div>
              </div>
              <div style={{ paddingTop: 14, borderTop: "1px solid #e5e7eb", fontSize: 12, color: "#9ca3af", textAlign: "center" }}>
                Ismael Cell · Assistência Técnica · {shareDate}
              </div>
            </div>
          </div>
        )}

        {sharingPeca && setor === "cliente" && (
          <div style={{ position: "fixed", left: "-9999px", top: 0 }}>
            <div ref={shareRef} style={{ width: 600, height: 900, position: "relative", fontFamily: "Inter, sans-serif", overflow: "hidden" }}>
              <img src={`${BASE}/share-bg-cliente.png`} crossOrigin="anonymous" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
              {/* Box 1: Modelo */}
              <div style={{ position: "absolute", left: "4%", top: "32%", width: "44%", height: "10%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "0 10px" }}>
                <div style={{ fontSize: 11, color: "#7dd3fc", fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", marginBottom: 2 }}>Modelo</div>
                <div style={{ fontSize: 20, color: "#ffffff", fontWeight: 700, textAlign: "center", lineHeight: 1.1, textShadow: "0 1px 4px rgba(0,0,0,0.6)" }}>{sharingPeca.modelo}</div>
              </div>
              {/* Box 2: Qualidade */}
              <div style={{ position: "absolute", left: "4%", top: "44.5%", width: "44%", height: "10%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "0 10px" }}>
                <div style={{ fontSize: 11, color: "#7dd3fc", fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", marginBottom: 2 }}>Qualidade</div>
                <div style={{ fontSize: 18, color: "#ffffff", fontWeight: 700, textAlign: "center", textShadow: "0 1px 4px rgba(0,0,0,0.6)" }}>{sharingPeca.qualidade}</div>
              </div>
              {/* Box 3: Valor */}
              <div style={{ position: "absolute", left: "4%", top: "57%", width: "44%", height: "10%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "0 10px" }}>
                <div style={{ fontSize: 11, color: "#7dd3fc", fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", marginBottom: 2 }}>Valor</div>
                <div style={{ fontSize: 26, color: "#4ade80", fontWeight: 800, textAlign: "center", letterSpacing: "-0.5px", textShadow: "0 1px 6px rgba(0,0,0,0.7)" }}>{formatMoney(sharingPeca.valor)}</div>
              </div>
            </div>
          </div>
        )}

      </DialogContent>
    </Dialog>
    <Dialog
      open={open && (Boolean(sharedImportPending) || sharedImportComplete || Boolean(sharedImportError))}
      onOpenChange={(next) => {
        if (!next) onSharedImportPendingCancel?.();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {sharedImportError
              ? <AlertTriangle className="h-5 w-5 text-amber-600" />
              : <Package className="h-5 w-5 text-emerald-600" />}
            {sharedImportError ? "Não foi possível ler a nota" : "Adicionar nota ao estoque"}
          </DialogTitle>
          <DialogDescription>
            {sharedImportError === "reader-unavailable"
              ? "O leitor está temporariamente indisponível. Nenhuma peça foi adicionada ao estoque."
              : sharedImportError === "note-unreadable"
                ? "Não consegui identificar as peças desta nota. Nenhuma peça foi adicionada ao estoque."
                : sharedImportComplete
              ? "A nota foi lida. Abrindo a conferência das peças."
              : "O app abriu antes da leitura. Aguarde enquanto o Atalho envia a nota e o servidor identifica as peças."}
          </DialogDescription>
        </DialogHeader>
        {sharedImportError ? (
          <div role="alert" className="flex flex-col items-center gap-4 py-5 text-center">
            <AlertTriangle className="h-12 w-12 text-amber-500" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">
              Compartilhe a foto ou o PDF novamente para tentar a leitura.
            </p>
            <Button type="button" variant="outline" onClick={() => onSharedImportPendingCancel?.()}>
              Fechar
            </Button>
          </div>
        ) : (
        <>
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-4 py-5 text-center">
          <div
            className="relative h-28 w-28"
            role="progressbar"
            aria-label="Progresso visual aproximado da leitura"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={sharedImportProgress}
          >
            <svg viewBox="0 0 120 120" className="-rotate-90 h-full w-full" aria-hidden="true">
              <defs>
                <linearGradient id="shared-import-progress-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#38bdf8" />
                  <stop offset="100%" stopColor="#2563eb" />
                </linearGradient>
              </defs>
              <circle cx="60" cy="60" r="48" fill="none" stroke="#dbeafe" strokeWidth="9" />
              <circle
                cx="60"
                cy="60"
                r="48"
                fill="none"
                stroke="url(#shared-import-progress-gradient)"
                strokeWidth="9"
                strokeLinecap="round"
                strokeDasharray={sharedImportRingCircumference}
                strokeDashoffset={sharedImportRingCircumference * (1 - sharedImportProgress / 100)}
                style={{ transition: "stroke-dashoffset 900ms cubic-bezier(0.22, 1, 0.36, 1)" }}
              />
            </svg>
            <div className="absolute inset-0 flex items-center justify-center">
              <Package className={`h-8 w-8 ${sharedImportComplete ? "text-blue-700" : "text-sky-600"}`} aria-hidden="true" />
            </div>
          </div>
          <p className="font-semibold tracking-tight">
            {sharedImportComplete
              ? "Leitura concluída"
              : sharedImportSlow
                ? "A leitura está demorando"
                : "Lendo sua nota"}
          </p>
          <p className="text-sm text-muted-foreground">
            {sharedImportComplete
              ? "Sua conferência vai abrir em instantes."
              : sharedImportSlow
                ? "Aguarde a resposta do Atalho. Se aparecer um erro, tente uma foto menor e compartilhe novamente."
                : "Depois da leitura, você confere as peças antes de adicioná-las. O estoque não muda sem sua confirmação."}
          </p>
          <p className="font-mono text-xs text-muted-foreground">
            Tempo decorrido: {sharedImportElapsedLabel}
          </p>
          {!sharedImportComplete && (
            <p className="text-[11px] text-muted-foreground/80">
              Indicador visual aproximado; a conferência abre quando a leitura terminar.
            </p>
          )}
        </div>
        {!sharedImportComplete && (
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => onSharedImportPendingCancel?.()}>
              Voltar ao catálogo
            </Button>
          </div>
        )}
        </>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
