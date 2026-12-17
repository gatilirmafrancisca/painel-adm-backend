import { ITransferencia } from "../models/Transferencia.js";
import * as FinanceTypes from "../types/transferencias.types.js";
import { MissingParamsError, InvalidEnumError, ConflictError } from "./errors.js";
import { escaparRegex } from "./regex.js";
import { codigoUtmValido, codigosUtm } from "../services/utm.service.js";
import { CAMPANHA_RIFA, type UtmCategoria } from "../types/utm.types.js";
import { Types } from "mongoose";

const hasOwnField = (obj: Record<string, any>, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const isEmptyValue = (value: unknown): boolean => value === undefined || value === null || value === "";

const validateStringField = (value: unknown, fieldLabel: string): string => {
    const normalized = String(value ?? "").trim();
    if (!normalized) {
        throw new MissingParamsError(`O campo '${fieldLabel}' não pode estar vazio.`);
    }
    return normalized;
};

// Diferente da idade do gato, o valor financeiro pode ter decimais (float)
const validateNumberField = (value: unknown, fieldLabel: string): number => {
    if (typeof value === "boolean" || isEmptyValue(value)) {
        throw new MissingParamsError(`O campo '${fieldLabel}' deve ser um número válido.`);
    }
    const parsed = Number(value);
    if (Number.isNaN(parsed) || parsed < 0) {
        throw new MissingParamsError(`O campo '${fieldLabel}' deve ser um número válido e maior ou igual a zero.`);
    }
    return parsed;
};

const validateDateField = (value: unknown, fieldLabel: string): Date => {
    if (isEmptyValue(value)) {
        throw new MissingParamsError(`O campo '${fieldLabel}' é obrigatório.`);
    }
    const date = new Date(value as any);
    if (isNaN(date.getTime())) {
        throw new MissingParamsError(`O campo '${fieldLabel}' deve ser uma data válida.`);
    }
    return date;
};

const validateEnumField = <T extends readonly string[]>(
    value: unknown,
    fieldLabel: string,
    allowedValues: T,
): T[number] => {
    if (value !== undefined && value !== null && typeof value !== "string") {
        throw new InvalidEnumError(`${fieldLabel} inválido. Valores permitidos: ${allowedValues.join(", ")}.`);
    }
    const normalized = validateStringField(value, fieldLabel);
    if (!allowedValues.includes(normalized)) {
        throw new InvalidEnumError(`${fieldLabel} inválido '${normalized}'. Valores permitidos: ${allowedValues.join(", ")}.`);
    }
    return normalized as T[number];
};

const parseNumberFormValue = (value: any): number | undefined => {
    if (typeof value === "number") return value;
    if (typeof value !== "string") return undefined;

    const normalized = value.trim();
    if (normalized === "") return undefined;

    const parsed = Number(normalized);
    return Number.isNaN(parsed) ? undefined : parsed;
};

const parseDateFormValue = (value: any): Date | undefined => {
    if (value instanceof Date) return value;
    if (typeof value !== "string" && typeof value !== "number") return undefined;
    
    const parsed = new Date(value);
    return isNaN(parsed.getTime()) ? undefined : parsed;
};

const DIA_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * "YYYY-MM-DD" (campo de data do formulário) vira meio-dia de Brasília
 * (15:00Z), para a data não "voltar um dia" em nenhum fuso. Outro formato
 * devolve undefined e segue o parse normal (ISO completo).
 */
export const lerDiaMeioDia = (value: unknown): Date | undefined => {
    if (typeof value !== "string") return undefined;
    const partes = DIA_REGEX.exec(value.trim());
    if (!partes) return undefined;
    const [ano, mes, dia] = [Number(partes[1]), Number(partes[2]), Number(partes[3])];
    const data = new Date(Date.UTC(ano, mes - 1, dia, 15));
    if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) {
        throw new MissingParamsError("O campo 'Data' deve ser uma data válida.");
    }
    return data;
};

export const normalizarDadosTransferencia = (data: Partial<ITransferencia> & Record<string, any>): Partial<ITransferencia> => {
    const rawData = data as Record<string, any>;
    const normalizedData: Partial<ITransferencia> & Record<string, any> = { ...data };

    if (hasOwnField(rawData, "valor")) {
        const valorConvertido = parseNumberFormValue(rawData.valor);
        normalizedData.valor = valorConvertido !== undefined || isEmptyValue(rawData.valor)
            ? valorConvertido
            : rawData.valor;
    }

    if (hasOwnField(rawData, "data")) {
        const dataConvertida = parseDateFormValue(rawData.data);
        normalizedData.data = dataConvertida !== undefined || isEmptyValue(rawData.data)
            ? dataConvertida
            : rawData.data;
    }

    if (hasOwnField(rawData, "dataConfirmacao") && !isEmptyValue(rawData.dataConfirmacao)) {
        const dataConfConvertida = lerDiaMeioDia(rawData.dataConfirmacao) ?? parseDateFormValue(rawData.dataConfirmacao);
        normalizedData.dataConfirmacao = dataConfConvertida !== undefined 
            ? dataConfConvertida 
            : rawData.dataConfirmacao;
    }

    // UTM vazia: a chave sai do objeto. Com `undefined` ela continuava
    // presente (o PATCH recusava) e o save do re-sync virava $unset.
    for (const field of ["utmSource", "utmMedium", "utmCampaign"] as const) {
        if (!hasOwnField(rawData, field)) continue;
        const valor = rawData[field];
        if (isEmptyValue(valor) || (typeof valor === "string" && valor.trim() === "")) {
            delete normalizedData[field];
        } else if (typeof valor !== "string") {
            throw new MissingParamsError(`O campo '${field}' deve ser texto.`);
        } else {
            normalizedData[field] = valor.trim();
        }
    }

    return normalizedData;
};

export const CATEGORIA_DOACAO = "DOACAO";

const UTM_CAMPOS = [
    ["utmSource", "SOURCE"],
    ["utmMedium", "MEDIUM"],
    ["utmCampaign", "CAMPAIGN"],
] as const satisfies readonly (readonly [string, UtmCategoria])[];

const ROTULO_UTM = { utmSource: "UtmSource", utmMedium: "UtmMedium", utmCampaign: "UtmCampaign" } as const;

export const montarFiltrosTransferencia = async (query: any): Promise<Record<string, any>> => {
    const filters: Record<string, any> = {};

    if (!query) return filters;

    if (query.tipo && FinanceTypes.TIPOMOVIMENTACAOTYPE.includes(query.tipo as FinanceTypes.TipoMovimentacaoType)) {
        filters.tipo = query.tipo;
    }

    if (query.status && FinanceTypes.STATUSFINANCEIROTYPE.includes(query.status as FinanceTypes.StatusFinanceiroType)) {
        filters.status = query.status;
    }

    if (query.metodoPagamento && FinanceTypes.METODOPAGAMENTOTYPE.includes(query.metodoPagamento as FinanceTypes.MetodoPagamentoType)) {
        filters.metodoPagamento = query.metodoPagamento;
    }

    // Filtro por UTM: vale qualquer tag cadastrada, ativa ou não (as inativas
    // continuam no histórico). Valor desconhecido é ignorado, como antes.
    for (const [campo, categoria] of UTM_CAMPOS) {
        const valor = query[campo];
        if (typeof valor === "string" && valor && await codigoUtmValido(categoria, valor, { incluirInativas: true })) {
            filters[campo] = valor;
        }
    }

    // Texto escapado: a busca vira regex e regex vinda do navegador não pode ser executada.
    if (typeof query.nomeDoador === "string" && query.nomeDoador.trim()) {
        filters.nomeDoador = { $regex: escaparRegex(query.nomeDoador.trim().slice(0, 100)), $options: "i" };
    }

    // Convertido para ObjectId para funcionar também no aggregate (que não faz cast)
    // Só 24 hex: isValid também aceita qualquer texto de 12 caracteres.
    if (typeof query.gatoId === "string" && /^[a-f0-9]{24}$/i.test(query.gatoId)) {
        filters.gatoId = new Types.ObjectId(String(query.gatoId));
    }

    // Categoria DOACAO: só entradas que não vieram da rifa solidária.
    // Sobrescreve 'tipo' e 'utmCampaign' para nunca misturar outros valores no resultado.
    if (query.categoria === CATEGORIA_DOACAO) {
        filters.tipo = "ENTRADA" satisfies FinanceTypes.TipoMovimentacaoType;
        filters.utmCampaign = { $ne: CAMPANHA_RIFA };
    }

    // Filtro por mês (ex: ?mes=10&ano=2026), no fuso de Brasília (UTC-3, sem horário de verão)
    if (query.mes && query.ano) {
        const mes = Number(query.mes);
        const ano = Number(query.ano);
        if (Number.isInteger(mes) && Number.isInteger(ano) && mes >= 1 && mes <= 12) {
            filters.dataConfirmacao = {
                $gte: new Date(Date.UTC(ano, mes - 1, 1, 3)),
                $lt: new Date(Date.UTC(ano, mes, 1, 3))
            };
        }
    }

    return filters;
};

export type OrigemTransferencia = "sync" | "manual";

export interface OpcoesValidacao {
    /** Quem está gravando. Padrão "manual" (o caminho mais restrito). */
    origem?: OrigemTransferencia;
    /** Sincronização do Mercado Pago: UTM desconhecida ou inativa não impede o registro. */
    tolerarUtmDesconhecida?: boolean;
    /** Sincronização do Mercado Pago: gclid malformado é descartado (com aviso) em vez de 400. */
    tolerarGclidInvalido?: boolean;
}

export const validarParametros = async (data: ITransferencia, opcoes: OpcoesValidacao = {}): Promise<any> => {
    const camposAusentes: string[] = [];

    // Validação de presença obrigatória
    if (isEmptyValue(data.valor)) camposAusentes.push("Valor");
    if (!String(data.tipo || "").trim()) camposAusentes.push("Tipo");
    if (!String(data.metodoPagamento || "").trim()) camposAusentes.push("Método de Pagamento");
    if (!String(data.status || "").trim()) camposAusentes.push("Status");
    if (!String(data.nomeDoador || "").trim()) camposAusentes.push("Nome do Doador");
    if (isEmptyValue(data.dataConfirmacao)) camposAusentes.push("Data");

    if (camposAusentes.length > 0) {
        throw new MissingParamsError(
            `Os seguintes campos obrigatórios estão ausentes ou vazios: ${camposAusentes.join(", ")}.`
        );
    }

    // Validação de Tipos e Enums
    validateNumberField(data.valor, "Valor");
    validateDateField(data.dataConfirmacao, "Data");
    validateEnumField(data.tipo, "Tipo", FinanceTypes.TIPOMOVIMENTACAOTYPE);
    validateEnumField(data.metodoPagamento, "Método de Pagamento", FinanceTypes.METODOPAGAMENTOTYPE);
    validateEnumField(data.status, "Status", FinanceTypes.STATUSFINANCEIROTYPE);
    for (const [campo, categoria] of UTM_CAMPOS) {
        const valor = data[campo];
        if (isEmptyValue(valor)) continue;
        const codigo = validateStringField(valor, ROTULO_UTM[campo]);

        // Só tags ativas, no cadastro manual. Na sincronização do Mercado
        // Pago o pagamento já aconteceu (o Pix fica até 30 min pendente, o
        // checkout do cartão fica aberto): se a tag foi desativada ou
        // excluída nesse meio-tempo, a entrada é registrada mesmo assim, com
        // a UTM que veio, em vez de o dinheiro sumir do financeiro.
        if (await codigoUtmValido(categoria, codigo, { incluirInativas: opcoes.tolerarUtmDesconhecida })) continue;

        if (opcoes.tolerarUtmDesconhecida) {
            console.warn(`[financeiro] ${ROTULO_UTM[campo]} '${codigo}' não está cadastrada; registrada mesmo assim.`, {
                mercadoPagoId: data.mercadoPagoId ?? "N/A",
            });
            continue;
        }

        const permitidos = await codigosUtm(categoria);
        throw new InvalidEnumError(`${ROTULO_UTM[campo]} inválido '${codigo}'. Valores permitidos: ${permitidos.join(", ")}.`);
    }

    // Validações opcionais (apenas se preenchidos)
    if (!isEmptyValue(data.gatoId) && !Types.ObjectId.isValid(String(data.gatoId))) {
        throw new MissingParamsError("O campo 'gatoId' deve ser um ID de MongoDB válido.");
    }
    
    if (!isEmptyValue(data.dataConfirmacao)) {
        validateDateField(data.dataConfirmacao, "Data de Confirmação");
    }
};


// ---------- Criação (sync e manual) ----------

/** Campos do modelo que um lançamento pode trazer. _id, createdAt etc. nunca passam. */
const CAMPOS_MODELO = [
    "valor", "tipo", "metodoPagamento", "status",
    "utmSource", "utmMedium", "utmCampaign",
    "gatoId", "nomeDoador", "emailDoador", "descricao", "dataConfirmacao",
] as const;

/** Só o sync do Mercado Pago grava estes. No manual eles dão 400. */
const CAMPOS_SO_SYNC = ["mercadoPagoId", "gclid"] as const;

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

const ehObjetoSimples = (valor: unknown): valor is Record<string, unknown> =>
    valor !== null && typeof valor === "object" && !Array.isArray(valor);

/**
 * Texto opcional: precisa ser string; vazio vira undefined. Acima do limite
 * dá 400, ou é cortado quando `cortar` (sync: o pagamento já aconteceu).
 */
const lerTextoOpcional = (valor: unknown, campo: string, maximo: number, cortar = false): string | undefined => {
    if (valor === undefined || valor === null) return undefined;
    if (typeof valor !== "string") {
        throw new MissingParamsError(`O campo '${campo}' deve ser texto.`);
    }
    const texto = valor.trim();
    if (!texto) return undefined;
    if (texto.length > maximo) {
        if (cortar) return texto.slice(0, maximo);
        throw new MissingParamsError(`O campo '${campo}' aceita no máximo ${maximo} caracteres.`);
    }
    return texto;
};

/** Valor de lançamento feito no painel: maior que zero, até 2 casas e até R$ 10 milhões. */
const validarValorManual = (valor: unknown): number => {
    if (typeof valor === "boolean" || isEmptyValue(valor) || (typeof valor !== "number" && typeof valor !== "string")) {
        throw new MissingParamsError("O campo 'Valor' deve ser um número válido.");
    }
    const numero = typeof valor === "number" ? valor : Number(String(valor).trim());
    if (!Number.isFinite(numero) || numero <= 0) {
        throw new MissingParamsError("O campo 'Valor' deve ser maior que zero.");
    }
    if (Math.abs(Math.round(numero * 100) - numero * 100) > 1e-6) {
        throw new MissingParamsError("O campo 'Valor' aceita no máximo 2 casas decimais.");
    }
    if (numero > FinanceTypes.VALOR_MAXIMO) {
        throw new MissingParamsError("O campo 'Valor' passou do máximo permitido.");
    }
    return Math.round(numero * 100) / 100;
};

const validarMetodoManual = (valor: unknown): FinanceTypes.MetodoPagamentoType => {
    const metodo = validateEnumField(valor, "Método de Pagamento", FinanceTypes.METODOPAGAMENTOTYPE);
    if (!(FinanceTypes.METODOS_MANUAIS as readonly string[]).includes(metodo)) {
        throw new InvalidEnumError(`Lançamentos manuais aceitam só ${FinanceTypes.METODOS_MANUAIS.join(", ")}. Mercado Pago entra sozinho pela sincronização.`);
    }
    return metodo;
};

const validarGatoId = (valor: unknown): Types.ObjectId => {
    if (typeof valor !== "string" || !OBJECT_ID_REGEX.test(valor)) {
        throw new MissingParamsError("O campo 'gatoId' deve ser um ID de MongoDB válido.");
    }
    return new Types.ObjectId(valor);
};

/**
 * Monta os dados de um lançamento novo a partir do corpo da requisição:
 * whitelist por origem, tipos conferidos (fecha a injeção de operador via
 * mercadoPagoId) e gclid validado antes de chegar ao Mongoose. Depois disso
 * ainda passa por validarParametros (obrigatórios, enums e UTM).
 */
export const prepararDadosTransferencia = (data: unknown, opcoes: OpcoesValidacao = {}): Record<string, any> => {
    if (!ehObjetoSimples(data)) {
        throw new MissingParamsError("Corpo da requisição inválido.");
    }
    const origem = opcoes.origem ?? "manual";
    const sync = origem === "sync";

    if (!sync) {
        for (const campo of CAMPOS_SO_SYNC) {
            if (hasOwnField(data, campo)) {
                throw new MissingParamsError(`O campo '${campo}' não pode ser enviado num lançamento manual.`);
            }
        }
    }

    const permitidos: readonly string[] = sync ? [...CAMPOS_MODELO, ...CAMPOS_SO_SYNC] : CAMPOS_MODELO;
    const selecionados: Record<string, any> = {};
    for (const campo of permitidos) {
        if (hasOwnField(data, campo)) selecionados[campo] = data[campo];
    }

    const dados: Record<string, any> = normalizarDadosTransferencia(selecionados);

    // Textos: só string, com limite. Nome vazio vira "Anônimo" antes de
    // validarParametros (que exige o campo).
    const nome = lerTextoOpcional(dados.nomeDoador, "nomeDoador", FinanceTypes.TAMANHO_MAXIMO.nomeDoador, sync);
    dados.nomeDoador = nome ?? "Anônimo";

    const descricao = lerTextoOpcional(dados.descricao, "descricao", FinanceTypes.TAMANHO_MAXIMO.descricao, sync);
    if (descricao) dados.descricao = descricao;
    else delete dados.descricao;

    if (sync) {
        // E-mail do pagador do Mercado Pago: se vier estranho, fica de fora (o pagamento já aconteceu).
        let email: string | undefined;
        try {
            email = lerTextoOpcional(dados.emailDoador, "emailDoador", FinanceTypes.TAMANHO_MAXIMO.emailDoador);
        } catch (erro) {
            if (typeof dados.emailDoador !== "string") throw erro;
            email = undefined;
        }
        if (email && EMAIL_REGEX.test(email)) dados.emailDoador = email;
        else delete dados.emailDoador;
    } else {
        const email = lerTextoOpcional(dados.emailDoador, "emailDoador", FinanceTypes.TAMANHO_MAXIMO.emailDoador);
        if (email && !EMAIL_REGEX.test(email)) {
            throw new MissingParamsError("O campo 'emailDoador' não parece um e-mail válido.");
        }
        if (email) dados.emailDoador = email;
        else delete dados.emailDoador;
    }

    if (isEmptyValue(dados.gatoId)) delete dados.gatoId;
    else dados.gatoId = validarGatoId(dados.gatoId);

    if (!sync) {
        if (!isEmptyValue(dados.valor)) dados.valor = validarValorManual(selecionados.valor);
        if (!isEmptyValue(dados.metodoPagamento)) dados.metodoPagamento = validarMetodoManual(dados.metodoPagamento);
        return dados;
    }

    // Valor e data do sync: tipos exatos (o MP manda número e string ISO).
    // Sem isso, um array como [5] passaria por Number() e chegaria ao Mongoose.
    if (typeof selecionados.valor !== "number" || !Number.isFinite(selecionados.valor)) {
        throw new MissingParamsError("O campo 'valor' deve ser um número.");
    }
    if (typeof selecionados.dataConfirmacao !== "string") {
        throw new MissingParamsError("O campo 'dataConfirmacao' deve ser uma data em texto.");
    }

    // mercadoPagoId: string no formato do MP. Objeto ({"$ne": null}) dá 400.
    if (isEmptyValue(dados.mercadoPagoId)) {
        delete dados.mercadoPagoId;
    } else if (typeof dados.mercadoPagoId !== "string" || !FinanceTypes.MERCADOPAGO_ID_REGEX.test(dados.mercadoPagoId)) {
        throw new MissingParamsError("O campo 'mercadoPagoId' é inválido.");
    }

    // gclid: vazio ou null some (comGclid=false filtra por $exists: false).
    const gclid = dados.gclid;
    if (isEmptyValue(gclid) || (typeof gclid === "string" && gclid.trim() === "")) {
        delete dados.gclid;
    } else if (typeof gclid === "string" && FinanceTypes.GCLID_REGEX.test(gclid.trim())) {
        dados.gclid = gclid.trim();
    } else if (opcoes.tolerarGclidInvalido) {
        console.warn("[financeiro] gclid inválido descartado.", { mercadoPagoId: dados.mercadoPagoId ?? "N/A" });
        delete dados.gclid;
    } else {
        throw new MissingParamsError("O campo 'gclid' é inválido.");
    }

    return dados;
};

// ---------- Edição (PATCH) ----------

const ALLOWED_PATCH_FIELDS = new Set([
    "tipo",
    "valor",
    "metodoPagamento",
    "status",
    "nomeDoador",
    "emailDoador",
    "descricao",
    "dataConfirmacao",
    "gatoId",
]);

/** Lançamentos do Mercado Pago: o resto seria sobrescrito pelo próximo aviso do MP. */
const CAMPOS_EDITAVEIS_MP = new Set(["descricao", "gatoId"]);

export const MENSAGEM_EDICAO_MP = "Lançamentos do Mercado Pago só permitem editar descrição e gato.";

/**
 * Valida o corpo do PATCH. Campo desconhecido dá 400; num lançamento do
 * Mercado Pago, campo fora de descrição/gato dá 409. emailDoador, descricao
 * e gatoId vazios (ou null) voltam como undefined: o campo é apagado.
 */
export const validatePatchParams = async (
    data: unknown,
    { mercadoPago = false }: { mercadoPago?: boolean } = {},
): Promise<Record<string, any>> => {
    if (!ehObjetoSimples(data)) {
        throw new MissingParamsError("Corpo da requisição inválido.");
    }
    const keys = Object.keys(data);

    if (keys.length === 0) {
        throw new MissingParamsError("Nenhum dado foi fornecido para atualização.");
    }

    for (const key of keys) {
        if (!ALLOWED_PATCH_FIELDS.has(key)) {
            throw new MissingParamsError(`O campo '${key.slice(0, 40)}' não é permitido na atualização.`);
        }
    }

    if (mercadoPago && keys.some((key) => !CAMPOS_EDITAVEIS_MP.has(key))) {
        throw new ConflictError(MENSAGEM_EDICAO_MP);
    }

    const payload: Record<string, any> = {};

    if (hasOwnField(data, "tipo")) {
        payload.tipo = validateEnumField(data.tipo, "Tipo", FinanceTypes.TIPOMOVIMENTACAOTYPE);
    }

    if (hasOwnField(data, "valor")) {
        payload.valor = validarValorManual(data.valor);
    }

    if (hasOwnField(data, "dataConfirmacao")) {
        const dia = lerDiaMeioDia(data.dataConfirmacao);
        payload.dataConfirmacao = dia ?? validateDateField(
            typeof data.dataConfirmacao === "string" ? data.dataConfirmacao : undefined,
            "dataConfirmacao",
        );
    }

    if (hasOwnField(data, "nomeDoador")) {
        payload.nomeDoador = lerTextoOpcional(data.nomeDoador, "nomeDoador", FinanceTypes.TAMANHO_MAXIMO.nomeDoador) ?? "Anônimo";
    }

    if (hasOwnField(data, "emailDoador")) {
        const email = lerTextoOpcional(data.emailDoador, "emailDoador", FinanceTypes.TAMANHO_MAXIMO.emailDoador);
        if (email && !EMAIL_REGEX.test(email)) {
            throw new MissingParamsError("O campo 'emailDoador' não parece um e-mail válido.");
        }
        payload.emailDoador = email;
    }

    if (hasOwnField(data, "descricao")) {
        payload.descricao = lerTextoOpcional(data.descricao, "descricao", FinanceTypes.TAMANHO_MAXIMO.descricao);
        // Num lançamento do MP, apagar a descrição não duraria: o próximo aviso
        // do Mercado Pago gravaria a descrição dele de novo.
        if (mercadoPago && !payload.descricao) {
            throw new MissingParamsError("Lançamentos do Mercado Pago precisam de uma descrição: edite o texto em vez de apagar.");
        }
    }

    if (hasOwnField(data, "gatoId")) {
        payload.gatoId = isEmptyValue(data.gatoId) ? undefined : validarGatoId(data.gatoId);
    }

    if (hasOwnField(data, "metodoPagamento")) {
        payload.metodoPagamento = validarMetodoManual(data.metodoPagamento);
    }

    if (hasOwnField(data, "status")) {
        payload.status = validateEnumField(data.status, "Status", FinanceTypes.STATUSFINANCEIROTYPE);
    }

    return payload;
};
