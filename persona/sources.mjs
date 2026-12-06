export function personaSources(manager){return manager.state.role?[{id:'current-core',path:manager.rolePath(manager.state.role),kind:'core',readable:true,text:manager.text(manager.state.role)}]:[];}
