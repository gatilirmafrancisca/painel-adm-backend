import Transferencia from "../models/Transferencia.js";
import { CAMPOS_EXPORTACAO } from "../types/transferencias.types.js";
import {
    montarFiltrosFinanceiro,
    montarOpcoesExportacao,
    montarOrdenacao,
    ROTULOS_FILTRO,
} from "../utils/financeiroFiltros.js";
import { gerarPlanilhaFinanceiro } from "../utils/planilha.js";
import { PROJECAO_MOVIMENTACAO } from "./financeiro.service.js";

export const CONTENT_TYPE_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export interface ArquivoExportado {
    buffer: Buffer;
    nomeArquivo: string;
}

const ROTULOS_ORDENACAO: Record<string, string> = {
    dataConfirmacao: "Data",
    valor: "Valor",
    createdAt: "Criado em",
};

/** Data de hoje em Brasília (AAAA-MM-DD), para o nome do arquivo. */
const hojeBrasilia = (agora: Date) => new Date(agora.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * Exporta para .xlsx exatamente o que a tabela mostra: mesmos filtros, mesma
 * ordenação e a mesma conta de página (skip = (pagina - 1) * limite).
 */
export const exportarFinanceiroXlsxService = async (
    query: Record<string, unknown>,
    usuarioId: string | undefined,
): Promise<ArquivoExportado> => {
    const { filtro, aplicados } = montarFiltrosFinanceiro(query);
    const { sort, ordenarPor, ordem } = montarOrdenacao(query);
    const { campos, limite, pagina, skip } = montarOpcoesExportacao(query);

    const linhas = await Transferencia.find(filtro)
        .select(PROJECAO_MOVIMENTACAO)
        .populate("gatoId", "nome")
        .sort(sort)
        .skip(skip)
        .limit(limite)
        .lean();

    const geradoEm = new Date();
    const filtros: [string, string][] = [
        ...Object.entries(aplicados).map(([chave, valor]) => [ROTULOS_FILTRO[chave] ?? chave, valor] as [string, string]),
        ["Ordenação", `${ROTULOS_ORDENACAO[ordenarPor]} (${ordem === "asc" ? "crescente" : "decrescente"})`],
        ["Página", String(pagina)],
        ["Limite de linhas", String(limite)],
        ["Linhas exportadas", String(linhas.length)],
        ["Colunas", campos.map((c) => CAMPOS_EXPORTACAO[c]).join(", ")],
    ];

    const buffer = await gerarPlanilhaFinanceiro({ linhas, campos, filtros, geradoEm });

    // Só ids e contagens no log: a planilha tem dados pessoais e gclid.
    console.info("[financeiro] exportação xlsx", { usuario: usuarioId ?? "N/A", linhas: linhas.length, colunas: campos.length });

    return { buffer, nomeArquivo: `financeiro-${hojeBrasilia(geradoEm)}.xlsx` };
};
