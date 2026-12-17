import { Types } from "mongoose";
import * as FinanceTypes from "../types/transferencias.types.js";
import { CODIGO_UTM_REGEX } from "../types/utm.types.js";
import { MissingParamsError, InvalidEnumError } from "./errors.js";
import { escaparRegex } from "./regex.js";

/**
 * Construtor estrito dos filtros das telas novas do financeiro
 * (/movimentacoes, /resumo e /exportar.xlsx). Diferente do antigo
 * montarFiltrosTransferencia, nada é ignorado em silêncio: valor inválido
 * ou repetido (?tipo=A&tipo=B vira array) responde 400.
 *
 * Os valores saem já tipados (Date, Number, ObjectId) porque o /resumo usa
 * aggregate, que não faz cast.
 */

type Query = Record<string, unknown>;

const ANOS_MAXIMOS = 5;
const DATA_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALOR_REGEX = /^\d+(\.\d{1,2})?$/;
const INTEIRO_REGEX = /^\d{1,9}$/;

export const ROTULOS_FILTRO: Record<string, string> = {
    tipo: "Tipo",
    status: "Status",
    metodoPagamento: "Método",
    utmSource: "Origem (utm_source)",
    utmMedium: "Mídia (utm_medium)",
    utmCampaign: "Campanha (utm_campaign)",
    gatoId: "Gato (id)",
    nomeDoador: "Nome contém",
    emailDoador: "E-mail contém",
    descricao: "Descrição contém",
    mercadoPagoId: "ID Mercado Pago",
    gclid: "gclid",
    comGclid: "Veio do Google Ads",
    valorMin: "Valor mínimo",
    valorMax: "Valor máximo",
    dataInicio: "Data de",
    dataFim: "Data até",
    criadoInicio: "Criado de",
    criadoFim: "Criado até",
};

/** Lê um parâmetro de texto único. Ausente ou vazio vira undefined; array ou objeto vira 400. */
export const lerParametro = (query: Query, chave: string): string | undefined => {
    const valor = query?.[chave];
    if (valor === undefined || valor === null) return undefined;
    if (typeof valor !== "string") {
        throw new MissingParamsError(`O filtro '${chave}' deve ser informado uma vez só, como texto.`);
    }
    const texto = valor.trim();
    return texto === "" ? undefined : texto;
};

const lerEnum = <T extends readonly string[]>(query: Query, chave: string, permitidos: T): T[number] | undefined => {
    const valor = lerParametro(query, chave);
    if (valor === undefined) return undefined;
    if (!permitidos.includes(valor)) {
        throw new InvalidEnumError(`Valor inválido para '${chave}'. Valores permitidos: ${permitidos.join(", ")}.`);
    }
    return valor as T[number];
};

const lerContem = (query: Query, chave: string, maximo: number): RegExp | undefined => {
    const valor = lerParametro(query, chave);
    if (valor === undefined) return undefined;
    if (valor.length > maximo) {
        throw new MissingParamsError(`O filtro '${chave}' aceita no máximo ${maximo} caracteres.`);
    }
    return new RegExp(escaparRegex(valor), "i");
};

/** "YYYY-MM-DD" no fuso de Brasília (UTC-3, sem horário de verão): início do dia às 03:00Z. */
const lerDia = (query: Query, chave: string): Date | undefined => {
    const valor = lerParametro(query, chave);
    if (valor === undefined) return undefined;
    const partes = DATA_REGEX.exec(valor);
    if (partes) {
        const [ano, mes, dia] = [Number(partes[1]), Number(partes[2]), Number(partes[3])];
        const data = new Date(Date.UTC(ano, mes - 1, dia, 3));
        if (data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia) {
            return data;
        }
    }
    throw new MissingParamsError(`O filtro '${chave}' deve ser uma data válida no formato AAAA-MM-DD.`);
};

const DIA_MS = 24 * 60 * 60 * 1000;

/** Intervalo [início 03:00Z, dia seguinte ao fim 03:00Z), com no máximo 5 anos. */
const lerIntervalo = (query: Query, chaveInicio: string, chaveFim: string) => {
    const inicio = lerDia(query, chaveInicio);
    const fim = lerDia(query, chaveFim);
    if (!inicio && !fim) return undefined;

    if (inicio && fim) {
        if (fim < inicio) {
            throw new MissingParamsError(`'${chaveFim}' não pode ser antes de '${chaveInicio}'.`);
        }
        const limite = new Date(inicio);
        limite.setUTCFullYear(limite.getUTCFullYear() + ANOS_MAXIMOS);
        if (fim > limite) {
            throw new MissingParamsError(`O intervalo entre '${chaveInicio}' e '${chaveFim}' pode ter no máximo ${ANOS_MAXIMOS} anos.`);
        }
    }

    const condicao: { $gte?: Date; $lt?: Date } = {};
    if (inicio) condicao.$gte = inicio;
    if (fim) condicao.$lt = new Date(fim.getTime() + DIA_MS);
    return condicao;
};

const lerValor = (query: Query, chave: string): number | undefined => {
    const valor = lerParametro(query, chave);
    if (valor === undefined) return undefined;
    if (!VALOR_REGEX.test(valor)) {
        throw new MissingParamsError(`O filtro '${chave}' deve ser um valor como 10 ou 10.50.`);
    }
    return Number(valor);
};

const lerInteiro = (query: Query, chave: string): number | undefined => {
    const valor = lerParametro(query, chave);
    if (valor === undefined) return undefined;
    if (!INTEIRO_REGEX.test(valor)) {
        throw new MissingParamsError(`O parâmetro '${chave}' deve ser um número inteiro.`);
    }
    return Number(valor);
};

export interface FiltrosFinanceiro {
    /** Filtro do Mongo, com valores já tipados. */
    filtro: Record<string, any>;
    /** Filtros informados (chave → texto como veio), para a aba "Filtros" da exportação. */
    aplicados: Record<string, string>;
}

export const montarFiltrosFinanceiro = (query: Query = {}): FiltrosFinanceiro => {
    const filtro: Record<string, any> = {};
    const aplicados: Record<string, string> = {};

    const tipo = lerEnum(query, "tipo", FinanceTypes.TIPOMOVIMENTACAOTYPE);
    if (tipo) filtro.tipo = tipo;

    const status = lerEnum(query, "status", FinanceTypes.STATUSFINANCEIROTYPE);
    if (status) filtro.status = status;

    const metodo = lerEnum(query, "metodoPagamento", FinanceTypes.METODOPAGAMENTOTYPE);
    if (metodo) filtro.metodoPagamento = metodo;

    // Só o formato: códigos antigos que já saíram do catálogo continuam filtráveis.
    for (const campo of ["utmSource", "utmMedium", "utmCampaign"] as const) {
        const valor = lerParametro(query, campo)?.toUpperCase();
        if (valor === undefined) continue;
        if (!CODIGO_UTM_REGEX.test(valor)) {
            throw new MissingParamsError(`O filtro '${campo}' deve ter de 2 a 40 letras sem acento, números ou "_".`);
        }
        filtro[campo] = valor;
    }

    const gatoId = lerParametro(query, "gatoId");
    if (gatoId !== undefined) {
        if (!Types.ObjectId.isValid(gatoId) || !/^[0-9a-fA-F]{24}$/.test(gatoId)) {
            throw new MissingParamsError("O filtro 'gatoId' deve ser um ID válido.");
        }
        filtro.gatoId = new Types.ObjectId(gatoId);
    }

    const nome = lerContem(query, "nomeDoador", 100);
    if (nome) filtro.nomeDoador = nome;

    const email = lerContem(query, "emailDoador", FinanceTypes.TAMANHO_MAXIMO.emailDoador);
    if (email) filtro.emailDoador = email;

    const descricao = lerContem(query, "descricao", 100);
    if (descricao) filtro.descricao = descricao;

    const mercadoPagoId = lerParametro(query, "mercadoPagoId");
    if (mercadoPagoId !== undefined) {
        if (!FinanceTypes.MERCADOPAGO_ID_REGEX.test(mercadoPagoId)) {
            throw new MissingParamsError("O filtro 'mercadoPagoId' deve ter até 64 letras, números, '-' ou '_'.");
        }
        filtro.mercadoPagoId = mercadoPagoId;
    }

    const gclid = lerParametro(query, "gclid");
    if (gclid !== undefined) {
        if (!FinanceTypes.GCLID_REGEX.test(gclid)) {
            throw new MissingParamsError("O filtro 'gclid' não tem um formato válido.");
        }
        filtro.gclid = gclid;
    }

    const comGclid = lerEnum(query, "comGclid", ["true", "false"] as const);
    if (comGclid === "true" && !filtro.gclid) {
        filtro.gclid = { $type: "string" };
    } else if (comGclid === "false") {
        if (filtro.gclid) {
            throw new MissingParamsError("Não dá para filtrar por um gclid e por 'sem Google Ads' ao mesmo tempo.");
        }
        filtro.gclid = { $exists: false };
    }

    const valorMin = lerValor(query, "valorMin");
    const valorMax = lerValor(query, "valorMax");
    if (valorMin !== undefined && valorMax !== undefined && valorMin > valorMax) {
        throw new MissingParamsError("'valorMin' não pode ser maior que 'valorMax'.");
    }
    if (valorMin !== undefined || valorMax !== undefined) {
        filtro.valor = {
            ...(valorMin !== undefined ? { $gte: valorMin } : {}),
            ...(valorMax !== undefined ? { $lte: valorMax } : {}),
        };
    }

    const confirmacao = lerIntervalo(query, "dataInicio", "dataFim");
    if (confirmacao) filtro.dataConfirmacao = confirmacao;

    const criado = lerIntervalo(query, "criadoInicio", "criadoFim");
    if (criado) filtro.createdAt = criado;

    for (const chave of Object.keys(ROTULOS_FILTRO)) {
        const valor = lerParametro(query, chave);
        if (valor !== undefined) aplicados[chave] = valor;
    }

    return { filtro, aplicados };
};

export interface Ordenacao {
    ordenarPor: FinanceTypes.OrdenavelType;
    ordem: "asc" | "desc";
    sort: Record<string, 1 | -1>;
}

/** Ordenação com _id sempre como desempate (paginação estável). */
export const montarOrdenacao = (query: Query = {}): Ordenacao => {
    const ordenarPor = lerEnum(query, "ordenarPor", FinanceTypes.ORDENAVEIS) ?? "dataConfirmacao";
    const ordem = lerEnum(query, "ordem", ["asc", "desc"] as const) ?? "desc";
    const direcao = ordem === "asc" ? 1 : -1;
    return { ordenarPor, ordem, sort: { [ordenarPor]: direcao, _id: direcao } };
};

export interface Paginacao {
    pagina: number;
    limite: number;
    skip: number;
}

const validarSkip = (pagina: number, limite: number): number => {
    if (pagina < 1) throw new MissingParamsError("O parâmetro 'pagina' deve ser 1 ou mais.");
    const skip = (pagina - 1) * limite;
    if (skip > FinanceTypes.SKIP_MAXIMO) {
        throw new MissingParamsError("Página longe demais. Use filtros para encontrar os lançamentos.");
    }
    return skip;
};

/** Paginação da tabela: limite em 10, 25, 50 ou 100 (padrão 25). */
export const montarPaginacao = (query: Query = {}): Paginacao => {
    const pagina = lerInteiro(query, "pagina") ?? 1;
    const limite = lerInteiro(query, "limite") ?? FinanceTypes.LIMITE_PADRAO;
    if (!(FinanceTypes.LIMITES_POR_PAGINA as readonly number[]).includes(limite)) {
        throw new MissingParamsError(`O parâmetro 'limite' deve ser ${FinanceTypes.LIMITES_POR_PAGINA.join(", ")}.`);
    }
    return { pagina, limite, skip: validarSkip(pagina, limite) };
};

export interface OpcoesExportacao extends Paginacao {
    campos: FinanceTypes.CampoExportacao[];
}

/** Exportação: colunas da whitelist (na ordem pedida), limite obrigatório de 1 a 10 000. */
export const montarOpcoesExportacao = (query: Query = {}): OpcoesExportacao => {
    const textoCampos = lerParametro(query, "campos");
    if (textoCampos === undefined) {
        throw new MissingParamsError("Escolha pelo menos uma coluna para exportar.");
    }
    const campos: FinanceTypes.CampoExportacao[] = [];
    for (const parte of textoCampos.split(",")) {
        const campo = parte.trim();
        if (!campo) continue;
        if (!Object.prototype.hasOwnProperty.call(FinanceTypes.CAMPOS_EXPORTACAO, campo)) {
            throw new InvalidEnumError(`Coluna inválida '${campo.slice(0, 40)}'. Valores permitidos: ${Object.keys(FinanceTypes.CAMPOS_EXPORTACAO).join(", ")}.`);
        }
        if (!campos.includes(campo as FinanceTypes.CampoExportacao)) campos.push(campo as FinanceTypes.CampoExportacao);
    }
    if (campos.length === 0) {
        throw new MissingParamsError("Escolha pelo menos uma coluna para exportar.");
    }

    const limite = lerInteiro(query, "limite");
    if (limite === undefined || limite < 1 || limite > FinanceTypes.LIMITE_EXPORTACAO) {
        throw new MissingParamsError(`O parâmetro 'limite' é obrigatório e vai de 1 a ${FinanceTypes.LIMITE_EXPORTACAO}.`);
    }
    const pagina = lerInteiro(query, "pagina") ?? 1;

    return { campos, limite, pagina, skip: validarSkip(pagina, limite) };
};
