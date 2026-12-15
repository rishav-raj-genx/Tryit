import {createContext,useContext} from 'react';
import type {ReportGateway} from './gateway';
export interface ReportsContextValue { readonly gateway:ReportGateway|null; readonly active:boolean; readonly actor:string }
export const ReportsContext=createContext<ReportsContextValue>({gateway:null,active:false,actor:'guest'});
export function useReports():ReportsContextValue{return useContext(ReportsContext);}
