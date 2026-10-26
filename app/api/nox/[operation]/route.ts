// Creator discovery is paused for this version. No upstream requests are made.
export async function GET(){return Response.json({connected:false,code:'PAUSED',message:'找达人功能已暂停。'},{status:410});}
export const POST=GET;
