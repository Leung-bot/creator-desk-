import { handle } from '../handler';
export const dynamic='force-dynamic';
type Context={params:Promise<{provider:string}>};
export async function PUT(request:Request,{params}:Context){return handle(request,(await params).provider,'save');}
export async function DELETE(request:Request,{params}:Context){return handle(request,(await params).provider,'disconnect');}
