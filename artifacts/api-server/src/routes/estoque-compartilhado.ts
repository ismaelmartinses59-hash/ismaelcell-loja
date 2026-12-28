import { eq, inArray, sql } from "drizzle-orm";
import { db, pecasTable } from "@workspace/db";

function normalizarIdentidade(modelo: string): string {
  return modelo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizarQualidade(qualidade: string): string {
  return qualidade
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export function chaveModeloCompartilhado(modelo: string): string {
  return normalizarIdentidade(modelo);
}

export function chaveEstoqueCompartilhado(modelo: string, qualidade: string): string {
  return `${chaveModeloCompartilhado(modelo)}::${normalizarQualidade(qualidade)}`;
}

export function mesmaPecaCompartilhada(
  a: { modelo: string; qualidade: string },
  b: { modelo: string; qualidade: string },
): boolean {
  return chaveEstoqueCompartilhado(a.modelo, a.qualidade) ===
    chaveEstoqueCompartilhado(b.modelo, b.qualidade);
}

export function calcularQuantidadeAposEntrada(
  quantidadesExistentes: number[],
  quantidadeRecebida: number,
): number {
  return Math.max(0, ...quantidadesExistentes) + Math.max(0, quantidadeRecebida);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function adicionarAoEstoqueCompartilhado(
  tx: Tx,
  item: {
    modelo: string;
    qualidade: string;
    valorCliente: string;
    valorLojista: string;
    valorCusto: string;
    quantidade: number;
  },
): Promise<"criado" | "somado"> {
  if (item.quantidade <= 0) return "somado";

  const chave = chaveEstoqueCompartilhado(item.modelo, item.qualidade);
  await tx.execute(sql`
    SELECT pg_advisory_xact_lock(hashtext('peca_identidade'), hashtext(${chave}))
  `);

  const rows = await tx
    .select()
    .from(pecasTable)
    .where(inArray(pecasTable.setor, ["cliente", "lojista"]))
    .orderBy(pecasTable.id);
  const correspondentes = rows.filter(
    (row) => chaveEstoqueCompartilhado(row.modelo, row.qualidade) === chave,
  );
  const cliente = correspondentes.find((row) => row.setor === "cliente");
  const lojista = correspondentes.find((row) => row.setor === "lojista");
  const novaQuantidade = calcularQuantidadeAposEntrada(
    correspondentes.map((row) => row.quantidade),
    item.quantidade,
  );

  if (cliente) {
    await tx
      .update(pecasTable)
      .set({ quantidade: novaQuantidade })
      .where(eq(pecasTable.id, cliente.id));
  } else {
    await tx.insert(pecasTable).values({
      modelo: item.modelo,
      qualidade: item.qualidade,
      valor: item.valorCliente,
      valorCusto: item.valorCusto,
      quantidade: novaQuantidade,
      setor: "cliente",
    });
  }

  if (lojista) {
    await tx
      .update(pecasTable)
      .set({ quantidade: novaQuantidade })
      .where(eq(pecasTable.id, lojista.id));
  } else {
    await tx.insert(pecasTable).values({
      modelo: item.modelo,
      qualidade: item.qualidade,
      valor: item.valorLojista,
      valorCusto: item.valorCusto,
      quantidade: novaQuantidade,
      setor: "lojista",
    });
  }

  return correspondentes.length > 0 ? "somado" : "criado";
}
