export const TIPOMOVIMENTACAOTYPE = ['ENTRADA', 'SAIDA'] as const;
export type TipoMovimentacaoType = typeof TIPOMOVIMENTACAOTYPE[number];

export const METODOPAGAMENTOTYPE = ['PIX', 'DINHEIRO', 'TRANSFERENCIA_BANCARIA', 'MERCADO_PAGO'] as const;
export type MetodoPagamentoType = typeof METODOPAGAMENTOTYPE[number];

export const STATUSFINANCEIROTYPE = ['PENDENTE', 'APROVADO', 'CANCELADO'] as const;
export type StatusFinanceiroType = typeof STATUSFINANCEIROTYPE[number];

// As tags de UTM não são mais fixas no código: ficam na coleção `utmtags`
// (ver api/types/utm.types.ts e a seção "UTM" do painel).
export type UtmSourceType = string;
export type UtmMediumType = string;
export type UtmCampaignType = string;

/** Métodos que um lançamento manual pode usar. MERCADO_PAGO só chega pelo sync. */
export const METODOS_MANUAIS = ['PIX', 'DINHEIRO', 'TRANSFERENCIA_BANCARIA'] as const satisfies readonly MetodoPagamentoType[];

/** Clique do Google Ads. A mesma regra vale nos 4 repositórios. */
export const GCLID_REGEX = /^[A-Za-z0-9_-]{10,500}$/;

/** Id de pagamento do Mercado Pago (string, nunca objeto: fecha injeção de operador). */
export const MERCADOPAGO_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export const LIMITES_POR_PAGINA = [10, 25, 50, 100] as const;
export const LIMITE_PADRAO = 25;
/** Linhas por exportação: mantém o .xlsx abaixo dos 4,5 MB de resposta da Vercel. */
export const LIMITE_EXPORTACAO = 10_000;
/** Maior skip aceito na paginação (listagem e exportação). */
export const SKIP_MAXIMO = 50_000;

export const ORDENAVEIS = ['dataConfirmacao', 'valor', 'createdAt'] as const;
export type OrdenavelType = typeof ORDENAVEIS[number];

/** Maior valor aceito num lançamento manual. */
export const VALOR_MAXIMO = 10_000_000;

export const TAMANHO_MAXIMO = {
    nomeDoador: 120,
    emailDoador: 254,
    descricao: 500,
} as const;

/** Colunas que a exportação aceita, na ordem em que aparecem na planilha. */
export const CAMPOS_EXPORTACAO = {
    dataConfirmacao: 'Data',
    tipo: 'Tipo',
    valor: 'Valor',
    status: 'Status',
    metodoPagamento: 'Método',
    nomeDoador: 'Nome / favorecido',
    emailDoador: 'E-mail',
    descricao: 'Descrição',
    utmSource: 'Origem (utm_source)',
    utmMedium: 'Mídia (utm_medium)',
    utmCampaign: 'Campanha (utm_campaign)',
    gclid: 'gclid (Google Ads)',
    gato: 'Gato',
    mercadoPagoId: 'ID Mercado Pago',
    createdAt: 'Criado em',
} as const;
export type CampoExportacao = keyof typeof CAMPOS_EXPORTACAO;
