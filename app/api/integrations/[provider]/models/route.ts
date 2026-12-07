import { handle } from '../../handler';
export const dynamic='force-dynamic';
export async function POST(request:Request,{params}:{params:Promise<{provider:string}>}){return handle(request,(await params).provider,'models');}
