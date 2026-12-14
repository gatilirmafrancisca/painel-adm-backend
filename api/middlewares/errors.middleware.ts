import { type Request, type Response, type NextFunction } from "express";

export function errorHandler(err: any, req: Request, res: Response, next: NextFunction) {

    if (err.name === "MissingParamsError") {
        return res.status(400).json({ message: err.message });
    }
    
    if (err.name === "InvalidEnumError") {
        return res.status(400).json({ message: err.message });
    }

    if (err.name === "InvalidIdError") {
        return res.status(400).json({ message: err.message });
    }

    if (err.name === "UnauthorizedError") {
        return res.status(401).json({ message: err.message });
    }

    if (err.name === "NotFoundError") {
        return res.status(404).json({ message: err.message });
    }

    if (err.name === "ConflictError") {
        return res.status(409).json({ message: err.message });
    }

    // Erros do Mongoose (tipo errado, campo fora das regras do schema): são
    // do cliente. A mensagem interna traz o valor recebido (pode ser e-mail
    // ou gclid), então nem ela vai para a resposta nem para o log: só o nome
    // do erro e os campos com problema.
    if (err.name === "CastError" || err.name === "ValidationError") {
        const campos = err.name === "ValidationError"
            ? Object.keys(err.errors ?? {})
            : [err.path].filter(Boolean);
        console.warn("[erro] dados recusados pelo banco", { erro: err.name, campos });
        return res.status(400).json({ message: "Dados inválidos. Confira os campos e tente de novo." });
    }

    // Erros do express.json (corpo grande demais, JSON malformado): são do
    // cliente, não do servidor.
    if (err.type === "entity.too.large") {
        return res.status(413).json({ message: "Requisição grande demais." });
    }
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({ message: "JSON inválido." });
    }

    console.error("Error:", err);
    res.status(500).json({ message: "Internal Server Error." });



}