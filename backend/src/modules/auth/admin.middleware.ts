import type { Response, NextFunction} from "express";
import type { AuthenticatedRequest } from "../../middleware/auth.middleware.js";
import { findUserRoleById } from "../auth/auth.repository.js";

export const authorizeAdmin = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
) => {
    try {
        if(!req.userId) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        const user = await findUserRoleById(req.userId);

        if(!user) {
            return res.status(401).json({
                success: false,
                message: "User not found",
            });
        }

        if(user.role !== "ADMIN") {
            return res.status(403).json({
                success: false,
                message: "Admin access required",
            });
        }
        next();
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error",
        });
    }
};