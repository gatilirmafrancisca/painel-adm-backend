import ExcelJS from "exceljs";
import { CAMPOS_EXPORTACAO, type CampoExportacao } from "../types/transferencias.types.js";

/** Limite de caracteres de uma célula do Excel. */
const MAXIMO_CELULA = 32_767;
const BRASILIA_MS = 3 * 60 * 60 * 1000;
const FORMATO_MOEDA = '"R$" #,##0.00';
const FORMATO_DATA = "dd/mm/yyyy hh:mm";

/**
 * Texto seguro numa célula (mesma regra do celulaCsv da rifa): sem
 * caracteres de controle, e fórmula neutralizada com "'" quando começa com
 * = + - @ tab ou CR. Cortado no limite de célula do Excel.
 */
export function textoSeguroPlanilha(valor: unknown): string {
    if (valor === null || valor === undefined) return "";
    // eslint-disable-next-line no-control-regex
    let texto = String(valor).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
    return texto.slice(0, MAXIMO_CELULA);
}

/**
 * O Excel não tem fuso: a data vai como "hora de parede" de Brasília
 * (UTC-3, sem horário de verão), que é o que a equipe vê no painel.
 */
export function dataBrasilia(valor: unknown): Date | null {
    if (!valor) return null;
    const data = new Date(valor as any);
    if (Number.isNaN(data.getTime())) return null;
    return new Date(data.getTime() - BRASILIA_MS);
}

export function textoDataBrasilia(valor: Date): string {
    const d = dataBrasilia(valor)!;
    const dois = (n: number) => String(n).padStart(2, "0");
    return `${dois(d.getUTCDate())}/${dois(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${dois(d.getUTCHours())}:${dois(d.getUTCMinutes())}`;
}

type TipoColuna = "texto" | "moeda" | "data";

interface DefinicaoColuna {
    tipo: TipoColuna;
    largura: number;
    valor: (linha: any) => unknown;
}

const ROTULOS_TIPO: Record<string, string> = { ENTRADA: "Entrada", SAIDA: "Saída" };
const ROTULOS_STATUS: Record<string, string> = { PENDENTE: "Pendente", APROVADO: "Aprovado", CANCELADO: "Cancelado" };
const ROTULOS_METODO: Record<string, string> = {
    PIX: "Pix",
    DINHEIRO: "Dinheiro",
    TRANSFERENCIA_BANCARIA: "Transferência bancária",
    MERCADO_PAGO: "Mercado Pago",
};

const COLUNAS: Record<CampoExportacao, DefinicaoColuna> = {
    dataConfirmacao: { tipo: "data", largura: 18, valor: (l) => l.dataConfirmacao },
    tipo: { tipo: "texto", largura: 10, valor: (l) => ROTULOS_TIPO[l.tipo] ?? l.tipo },
    valor: { tipo: "moeda", largura: 14, valor: (l) => l.valor },
    status: { tipo: "texto", largura: 12, valor: (l) => ROTULOS_STATUS[l.status] ?? l.status },
    metodoPagamento: { tipo: "texto", largura: 22, valor: (l) => ROTULOS_METODO[l.metodoPagamento] ?? l.metodoPagamento },
    nomeDoador: { tipo: "texto", largura: 28, valor: (l) => l.nomeDoador },
    emailDoador: { tipo: "texto", largura: 30, valor: (l) => l.emailDoador },
    descricao: { tipo: "texto", largura: 40, valor: (l) => l.descricao },
    utmSource: { tipo: "texto", largura: 20, valor: (l) => l.utmSource },
    utmMedium: { tipo: "texto", largura: 20, valor: (l) => l.utmMedium },
    utmCampaign: { tipo: "texto", largura: 24, valor: (l) => l.utmCampaign },
    gclid: { tipo: "texto", largura: 40, valor: (l) => l.gclid },
    gato: { tipo: "texto", largura: 20, valor: (l) => (l.gatoId && typeof l.gatoId === "object" ? l.gatoId.nome : "") },
    mercadoPagoId: { tipo: "texto", largura: 18, valor: (l) => l.mercadoPagoId },
    createdAt: { tipo: "data", largura: 18, valor: (l) => l.createdAt },
};

const celula = (tipo: TipoColuna, valor: unknown) => {
    if (tipo === "moeda") {
        const numero = Number(valor);
        return Number.isFinite(numero) ? numero : null;
    }
    if (tipo === "data") return dataBrasilia(valor);
    return textoSeguroPlanilha(valor);
};

export interface DadosPlanilhaFinanceiro {
    linhas: any[];
    campos: CampoExportacao[];
    /** Pares [rótulo, valor] da aba "Filtros". */
    filtros: [string, string][];
    geradoEm: Date;
}

/** Monta o .xlsx do financeiro: aba "Movimentações" e aba "Filtros". */
export async function gerarPlanilhaFinanceiro({ linhas, campos, filtros, geradoEm }: DadosPlanilhaFinanceiro): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Painel Gatil";
    workbook.created = geradoEm;

    const aba = workbook.addWorksheet("Movimentações", {
        views: [{ state: "frozen", ySplit: 1 }],
    });
    aba.columns = campos.map((campo) => ({
        header: CAMPOS_EXPORTACAO[campo],
        key: campo,
        width: COLUNAS[campo].largura,
        ...(COLUNAS[campo].tipo === "moeda" ? { style: { numFmt: FORMATO_MOEDA } } : {}),
        ...(COLUNAS[campo].tipo === "data" ? { style: { numFmt: FORMATO_DATA } } : {}),
    }));
    aba.getRow(1).font = { bold: true };

    for (const linha of linhas) {
        aba.addRow(campos.map((campo) => celula(COLUNAS[campo].tipo, COLUNAS[campo].valor(linha))));
    }

    aba.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: campos.length } };

    const abaFiltros = workbook.addWorksheet("Filtros");
    abaFiltros.columns = [
        { header: "Filtro", key: "filtro", width: 28 },
        { header: "Valor", key: "valor", width: 48 },
    ];
    abaFiltros.getRow(1).font = { bold: true };
    abaFiltros.addRow(["Gerado em (horário de Brasília)", textoDataBrasilia(geradoEm)]);
    for (const [rotulo, valor] of filtros) {
        abaFiltros.addRow([textoSeguroPlanilha(rotulo), textoSeguroPlanilha(valor)]);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer as ArrayBuffer);
}
