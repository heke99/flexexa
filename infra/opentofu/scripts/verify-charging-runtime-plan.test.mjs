import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture as foundation} from './charging-plan.fixture.mjs';
import {runtimeAddresses,verifyRuntimePlan,normalizeContainerReadback} from './verify-charging-runtime-plan.mjs';
function fixture(){
 const plan=foundation(),prefix='module.charging_api[0].',provider_name='registry.opentofu.org/hashicorp/aws';
 const role=name=>({name:'flexexa-dev-charging-api-'+name,permissions_boundary:'arn:aws:iam::938095765653:policy/FlexexaChargingTaskBoundaryDev',assume_role_policy:JSON.stringify({Statement:[{Principal:{Service:'ecs-tasks.amazonaws.com'},Action:'sts:AssumeRole'}]})});
 const values={
 'aws_iam_role.execution':role('execution'),'aws_iam_role.task':role('task'),
 'aws_ecs_task_definition.api':{family:'flexexa-dev-charging-api',cpu:'256',memory:'512',network_mode:'awsvpc',requires_compatibilities:['FARGATE'],container_definitions:JSON.stringify([{name:'api',user:'65532:65532',readonlyRootFilesystem:true,linuxParameters:{capabilities:{drop:['ALL']}},image:'938095765653.dkr.ecr.eu-north-1.amazonaws.com/flexexa/dev/api@sha256:'+'a'.repeat(64),environment:[{name:'SUPABASE_URL',value:'https://zhgwlvmtvwjftyjmgljw.supabase.co'},{name:'SUPABASE_PUBLISHABLE_KEY',value:'sb_publishable_fixture'},{name:'PORT',value:'8080'}]}])},
 'aws_ecs_service.api':{name:'flexexa-dev-charging-api',desired_count:1,launch_type:'FARGATE',network_configuration:[{assign_public_ip:false}],deployment_circuit_breaker:[{rollback:true}]},
 'aws_lb_listener.https':{port:443,protocol:'HTTPS',certificate_arn:'arn:aws:acm:eu-north-1:938095765653:certificate/4bba5691-0345-4941-bb65-14572415bce9'}
 };
 for(const [kind,name,port] of [['ingress','https',443],['ingress','task_edge',8080],['egress','edge_task',8080],['egress','tls',443]])values['aws_vpc_security_group_'+kind+'_rule.'+name]={from_port:port,to_port:port,ip_protocol:'tcp'};
 const resources=runtimeAddresses.map(name=>({address:prefix+name,mode:'managed',type:name.split('.')[0],provider_name,values:values[name]??{}}));
 plan.planned_values.root_module.child_modules.push({address:'module.charging_api[0]',resources});
 plan.resource_changes.push(...resources.map(r=>({...r,change:{actions:['create'],before:null,after:structuredClone(r.values)}})));
 return plan;
}
const runtime=p=>p.planned_values.root_module.child_modules.at(-1).resources;
test('exact isolated initial runtime accepted',()=>assert.equal(verifyRuntimePlan(fixture()).runtime_creates,18));
test('FORTS-29 release admits only the reviewed ECR digest in both plan projections',()=>{
 const expectedDigest=`sha256:${'a'.repeat(64)}`;
 assert.throws(()=>verifyRuntimePlan(fixture(),{expectedDigest:`sha256:${'b'.repeat(64)}`}),/reviewed image digest/);
 const p=fixture();
 const task=p.resource_changes.find(r=>r.type==='aws_ecs_task_definition').change.after;
 task.container_definitions=task.container_definitions.replace(expectedDigest,`sha256:${'b'.repeat(64)}`);
 assert.throws(()=>verifyRuntimePlan(p,{expectedDigest}),/reviewed image digest/);
 assert.equal(verifyRuntimePlan(fixture(),{expectedDigest}).runtime_creates,18);
});
test('extra or missing runtime resource rejected',()=>{const p=fixture();runtime(p).pop();assert.throws(()=>verifyRuntimePlan(p));});
test('replacement and update rejected',()=>{for(const actions of [['update'],['delete','create']]){const p=fixture();p.resource_changes.at(-1).change.actions=actions;assert.throws(()=>verifyRuntimePlan(p));}});
test('unbounded IAM role rejected',()=>{const p=fixture();runtime(p).find(r=>r.type==='aws_iam_role').values.permissions_boundary='other';assert.throws(()=>verifyRuntimePlan(p));});
test('root, mutable image, writeable root or service key rejected',()=>{for(const mutation of [c=>c.user='0',c=>c.image='node:latest',c=>c.readonlyRootFilesystem=false,c=>c.environment[1].value='service-role']){const p=fixture(),td=runtime(p).find(r=>r.type==='aws_ecs_task_definition').values,c=JSON.parse(td.container_definitions);mutation(c[0]);td.container_definitions=JSON.stringify(c);assert.throws(()=>verifyRuntimePlan(p));}});
test('unsafe change-after cannot hide behind safe planned values',()=>{const p=fixture();p.resource_changes.find(r=>r.type==='aws_ecs_service').change.after.network_configuration[0].assign_public_ip=true;assert.throws(()=>verifyRuntimePlan(p));});
test('foundation edits remain rejected',()=>{const p=fixture();p.resource_changes[0].change.actions=['update'];assert.throws(()=>verifyRuntimePlan(p));});

test('partial verified create recovery and later no-op plan are accepted',()=>{const p=fixture();for(const r of p.resource_changes.filter(r=>r.address.startsWith('module.charging_api'))){r.change.actions=['no-op'];r.change.before=structuredClone(r.change.after);}assert.equal(verifyRuntimePlan(p).runtime_noop,18);p.resource_changes.at(-1).change.actions=['create'];p.resource_changes.at(-1).change.before=null;assert.equal(verifyRuntimePlan(p).runtime_creates,1);});

test('tainted task is reviewable only in explicit read-only review mode',()=>{const p=fixture(),r=p.resource_changes.find(r=>r.type==='aws_ecs_task_definition');r.change.actions=['delete','create'];r.action_reason='replace_because_tainted';r.change.before={...r.change.after,arn:'arn:aws:ecs:eu-north-1:938095765653:task-definition/flexexa-dev-charging-api:1'};assert.throws(()=>verifyRuntimePlan(p));assert.equal(verifyRuntimePlan(p,{reviewTaintedTask:true}).runtime_resources,18);r.action_reason='replace_because_cannot_update';assert.throws(()=>verifyRuntimePlan(p,{reviewTaintedTask:true}));});

test('only harmless ECS default arrays and same host port normalize',()=>{const a=[{portMappings:[{containerPort:8080}],linuxParameters:{capabilities:{drop:['ALL']}}}],b=structuredClone(a);b[0].portMappings[0].hostPort=8080;b[0].mountPoints=[];b[0].systemControls=[];b[0].volumesFrom=[];b[0].linuxParameters.capabilities.add=[];assert.equal(normalizeContainerReadback(JSON.stringify(a)),normalizeContainerReadback(JSON.stringify(b)));b[0].portMappings[0].hostPort=9000;assert.notEqual(normalizeContainerReadback(JSON.stringify(a)),normalizeContainerReadback(JSON.stringify(b)));});

test('execution role computed inline view must match the separately managed policy exactly',()=>{const p=fixture(),rows=runtime(p),policy={name:'owned-policy',policy:JSON.stringify({Statement:[{Action:'logs:PutLogEvents'}]})};Object.assign(rows.find(r=>r.type==='aws_iam_role_policy').values,policy);const tags_all={Project:'flexexa',Environment:'dev',ManagedBy:'opentofu'};p.resource_drift=[{address:'module.charging_api[0].aws_iam_role.execution',type:'aws_iam_role',change:{actions:['update'],before:{id:'execution',tags_all,inline_policy:[]},after:{id:'execution',tags_all,inline_policy:[policy]}}}];assert.equal(verifyRuntimePlan(p).runtime_resources,18);p.resource_drift[0].change.after.inline_policy=[{...policy,policy:'{}'}];assert.throws(()=>verifyRuntimePlan(p));});

test('EIP association readback must point only at its managed NAT interface',()=>{const p=fixture(),rows=runtime(p),tags_all={Project:'flexexa',Environment:'dev',ManagedBy:'opentofu'},nat={allocation_id:'eipalloc-0cbdaaab41d1ac508',network_interface_id:'eni-reviewed',private_ip:'10.40.0.10'};Object.assign(rows.find(r=>r.type==='aws_nat_gateway').values,nat);p.resource_drift=[{address:'module.charging_api[0].aws_eip.egress',type:'aws_eip',change:{actions:['update'],before:{id:nat.allocation_id,tags_all,association_id:'',network_interface:'',network_interface_owner_id:'',private_ip:''},after:{id:nat.allocation_id,tags_all,association_id:'eipassoc-037319886320a1af2',network_interface:nat.network_interface_id,network_interface_owner_id:'938095765653',private_ip:nat.private_ip}}}];assert.equal(verifyRuntimePlan(p).runtime_resources,18);p.resource_drift[0].change.after.network_interface='eni-other';assert.throws(()=>verifyRuntimePlan(p));});

test('private route table computed routes require their managed NAT route owner',()=>{const p=fixture(),rs=runtime(p),address='module.foundation.aws_route_table.private["eu-north-1a"]',target=p.planned_values.root_module.child_modules[0].resources.find(r=>r.address===address),before={...target.values,id:'rtb-reviewed',region:'eu-north-1',route:[]},after={...before,route:[{cidr_block:'0.0.0.0/0',nat_gateway_id:'nat-reviewed'}]};target.values=after;const change=p.resource_changes.find(r=>r.address===address);change.change.before=after;change.change.after=after;rs.find(r=>r.type==='aws_nat_gateway').values.id='nat-reviewed';Object.assign(rs.find(r=>r.type==='aws_route').values,{route_table_id:after.id,nat_gateway_id:'nat-reviewed',destination_cidr_block:'0.0.0.0/0',state:'active',origin:'CreateRoute'});p.resource_drift=[{address,mode:'managed',type:'aws_route_table',change:{actions:['update'],before,after}}];assert.equal(verifyRuntimePlan(p).runtime_resources,18);p.resource_drift[0].change.after={...after,route:[{cidr_block:'0.0.0.0/0',nat_gateway_id:'nat-other'}]};assert.throws(()=>verifyRuntimePlan(p));});
test('computed security group views require their exact separately managed rule owner',()=>{
 for(const [group,key,ownerName,publicRule] of [['edge','ingress','aws_vpc_security_group_ingress_rule.https',true],['edge','egress','aws_vpc_security_group_egress_rule.edge_task',false],['task','ingress','aws_vpc_security_group_ingress_rule.task_edge',false],['task','egress','aws_vpc_security_group_egress_rule.tls',true]]){
  const p=fixture(),rs=runtime(p),prefix='module.charging_api[0].',tags_all={Project:'flexexa',Environment:'dev',ManagedBy:'opentofu'},peer=group==='edge'?'task':'edge';
  for(const n of ['edge','task'])Object.assign(rs.find(r=>r.address===prefix+'aws_security_group.'+n).values,{id:'sg-'+n,tags_all});
  const port=publicRule?443:8080,owner=rs.find(r=>r.address===prefix+ownerName),v=owner.values;Object.assign(v,{security_group_id:'sg-'+group,...(publicRule?{cidr_ipv4:'0.0.0.0/0'}:{referenced_security_group_id:'sg-'+peer})});
  const change=p.resource_changes.find(r=>r.address===owner.address);change.change={actions:['no-op'],before:structuredClone(v),after:structuredClone(v)};
  const before={id:'sg-'+group,tags_all,[key]:[]},rule={cidr_blocks:publicRule?['0.0.0.0/0']:[],description:'',from_port:port,to_port:port,protocol:'tcp',security_groups:publicRule?[]:['sg-'+peer],self:false,ipv6_cidr_blocks:[],prefix_list_ids:[]},after={...before,[key]:[rule]};
  p.resource_drift=[{address:prefix+'aws_security_group.'+group,type:'aws_security_group',change:{actions:['update'],before,after}}];
  assert.equal(verifyRuntimePlan(p).runtime_resources,18);after[key].push({...rule,from_port:22,to_port:22});assert.throws(()=>verifyRuntimePlan(p));
 }
});

test('target group load balancer projection requires the exact unchanged listener owner',()=>{const p=fixture(),rs=runtime(p),prefix='module.charging_api[0].',tags_all={Project:'flexexa',Environment:'dev',ManagedBy:'opentofu'},lb=rs.find(r=>r.type==='aws_lb').values;lb.arn='arn:reviewed-lb';const listener=rs.find(r=>r.type==='aws_lb_listener').values;Object.assign(listener,{load_balancer_arn:lb.arn,default_action:[{type:'forward',target_group_arn:'arn:reviewed-target'}]});const owner=p.resource_changes.find(r=>r.type==='aws_lb_listener');owner.change={actions:['no-op'],before:structuredClone(listener),after:structuredClone(listener)};p.resource_drift=[{address:prefix+'aws_lb_target_group.api',type:'aws_lb_target_group',change:{actions:['update'],before:{id:'target',arn:'arn:reviewed-target',tags_all,load_balancer_arns:[]},after:{id:'target',arn:'arn:reviewed-target',tags_all,load_balancer_arns:[lb.arn]}}}];assert.equal(verifyRuntimePlan(p).runtime_resources,18);p.resource_drift[0].change.after.load_balancer_arns.push('arn:other');assert.throws(()=>verifyRuntimePlan(p));});
function energyPeerFixture(){
 const p=fixture(),rs=runtime(p),prefix='module.charging_api[0].',tags_all={Project:'flexexa',Environment:'dev',ManagedBy:'opentofu'},edge='sg-0b3062b2e7a019572',task='sg-00ed64209d55b98ea',vpc_id='vpc-0e6b5f83999698112';
 for(const [name,id] of [['edge',edge],['task',task]])Object.assign(rs.find(r=>r.address===prefix+'aws_security_group.'+name).values,{id,vpc_id,tags_all});
 const owner=rs.find(r=>r.address===prefix+'aws_vpc_security_group_egress_rule.edge_task');Object.assign(owner.values,{security_group_id:edge,referenced_security_group_id:task});
 for(const row of [owner,rs.find(r=>r.address===prefix+'aws_security_group.edge')])p.resource_changes.find(r=>r.address===row.address).change={actions:['no-op'],before:structuredClone(row.values),after:structuredClone(row.values)};
 const before={id:edge,vpc_id,tags_all,egress:[]},rule={cidr_blocks:[],description:'',from_port:8080,to_port:8080,protocol:'tcp',security_groups:[task,'sg-08817d86ba10859c6'],self:false,ipv6_cidr_blocks:[],prefix_list_ids:[]};
 p.resource_drift=[{address:prefix+'aws_security_group.edge',type:'aws_security_group',change:{actions:['update'],before,after:{...before,egress:[rule]}}}];return p;
}
test('reviewed CloudFormation Energy peer is accepted only alongside the unchanged managed runtime rule',()=>{
 for(const reversed of [false,true]){const p=energyPeerFixture();if(reversed)p.resource_drift[0].change.after.egress[0].security_groups.reverse();assert.equal(verifyRuntimePlan(p).runtime_resources,18);}
});
test('Energy peer projection rejects other peers, CIDRs, ports, VPCs and changed rule ownership',()=>{
 for(const mutate of [p=>p.resource_drift[0].change.after.egress[0].security_groups.push('sg-other'),p=>p.resource_drift[0].change.after.egress[0].security_groups[1]='sg-other',p=>p.resource_drift[0].change.after.egress[0].cidr_blocks=['0.0.0.0/0'],p=>p.resource_drift[0].change.after.egress[0].from_port=22,p=>p.resource_drift[0].change.after.vpc_id='vpc-other',p=>p.resource_changes.find(r=>r.address.endsWith('aws_vpc_security_group_egress_rule.edge_task')).change.after.referenced_security_group_id='sg-other']){const p=energyPeerFixture();mutate(p);assert.throws(()=>verifyRuntimePlan(p));}
});


test('verified production Energy peer accepts only exact reviewed peer sets',()=>{
 for(const peers of [['sg-00ed64209d55b98ea','sg-08f6b75727082b88a'],['sg-00ed64209d55b98ea','sg-08817d86ba10859c6','sg-08f6b75727082b88a']]){
  for(const reverse of [false,true]){const p=energyPeerFixture();p.resource_drift[0].change.after.egress[0].security_groups=reverse?[...peers].reverse():peers;assert.equal(verifyRuntimePlan(p).runtime_resources,18);}
 }
});
test('production peer readback rejects unknown peers, duplicates and changed edge ownership',()=>{
 for(const mutate of [
  p=>p.resource_drift[0].change.after.egress[0].security_groups.push('sg-other'),
  p=>p.resource_drift[0].change.after.egress[0].security_groups.push('sg-08f6b75727082b88a'),
  p=>p.resource_drift[0].change.after.egress[0].cidr_blocks=['0.0.0.0/0'],
  p=>p.resource_drift[0].change.after.egress[0].to_port=8081,
  p=>p.resource_drift[0].change.after.id='sg-other',
  p=>p.resource_changes.find(r=>r.address.endsWith('aws_security_group.edge')).change.actions=['update']
 ]){const p=energyPeerFixture();p.resource_drift[0].change.after.egress[0].security_groups.push('sg-08f6b75727082b88a');mutate(p);assert.throws(()=>verifyRuntimePlan(p));}
});
