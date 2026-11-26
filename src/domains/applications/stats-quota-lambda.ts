import "server-only";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";

const region = "eu-north-1";
const functionArnPattern = /^arn:aws:lambda:eu-north-1:(\d{12}):function:flexexa-(?:dev|production)-application-stats-quota:live$/;
const roleArnPattern = /^arn:aws:iam::(\d{12}):role\/flexexa-(?:dev|production)-application-stats-quota-invoke$/;

export function createLambdaQuotaInvoker(env: NodeJS.ProcessEnv) {
 const functionArn = env.FLEXEXA_APPLICATION_STATS_LAMBDA_ARN ?? "";
 const roleArn = env.FLEXEXA_APPLICATION_STATS_LAMBDA_ROLE_ARN ?? "";
 const account = functionArnPattern.exec(functionArn)?.[1];
 if (!account || roleArnPattern.exec(roleArn)?.[1] !== account || env.VERCEL !== "1" ||
     functionArn.includes("-production-") !== roleArn.includes("-production-") ||
     functionArn.includes("-production-") !== (env.VERCEL_ENV === "production") ||
     (env.VERCEL_ENV !== "production" && env.VERCEL_ENV !== "preview")) return null;

 const client = new LambdaClient({
  region, endpoint: `https://lambda.${region}.amazonaws.com`, maxAttempts: 1,
  credentials: awsCredentialsProvider({
   roleArn, roleSessionName: "flexexa-stats-quota", durationSeconds: 900,
   clientConfig: {
    region, endpoint: `https://sts.${region}.amazonaws.com`, maxAttempts: 1,
    requestHandler: {connectionTimeout: 750, requestTimeout: 1_000, throwOnRequestTimeout: true},
   },
  }),
 });
 return async (identity: string): Promise<unknown> => {
  const { StatusCode, FunctionError, Payload } = await client.send(new InvokeCommand({
   FunctionName: functionArn,
   InvocationType: "RequestResponse",
   Payload: Buffer.from(JSON.stringify({identity})),
  }), { abortSignal: AbortSignal.timeout(2_000) });
  if (StatusCode !== 200 || FunctionError || !Payload || Payload.length > 64) throw new Error("STATS_LAMBDA_UNAVAILABLE");
  return JSON.parse(Buffer.from(Payload).toString("utf8"));
 };
}
