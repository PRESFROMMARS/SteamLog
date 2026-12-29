export interface FillingInput {
 id?:number;
 name:string;
 barcode:string;
 productIds:number[];
 addBarcodes?:string[];
 removeBarcodes?:string[];
}

export interface FillingBagsInput {
 barcode:string;
 bags:number;
 lotId?:number;
 operator?:string;
}

interface FillingAdjustmentBase {
 fillingId:number;
 expectedBags:number;
 expectedRevision:number;
 reason:string;
 operator:string;
}

export type FillingAdjustmentInput=FillingAdjustmentBase&(
 {kind:'stocktake';countedBags:number}|
 {kind:'damage'|'return';bags:number;lotId?:number}
);

export interface FillingUndoInput {
 movementId:number;
 expectedRevision:number;
 reason:string;
 operator:string;
}

export type FillingMovementKind='receipt'|'open'|'stocktake'|'damage'|'return'|'reversal';

export interface FillingMovement {
 id:number;
 fillingId:number;
 kind:FillingMovementKind;
 delta:number;
 beforeBags:number;
 afterBags:number;
 createdAt:string;
 reason:string|null;
 operator:string|null;
 reversesId:number|null;
 reversedById:number|null;
 undoBlockedReason:string|null;
}

export interface FillingStock {
 id:number;
 name:string;
 barcode:string;
 barcodes:string[];
 productIds:number[];
 sealedBags:number;
 revision:number;
}

export interface FillingLot {
 id:number;
 fillingId:number;
 receivedAt:string;
 receivedBags:number;
 sealedBags:number;
 source:'receipt'|'stocktake';
 hasOpening:boolean;
 awaitingFirstSale:boolean;
 needsReview:boolean;
 firstSale:{id:number;createdAt:string;productName:string}|null;
}

export interface FillingAlert {
 id:number;
 fillingId:number;
 fillingName:string;
 level:0|1;
 createdAt:string;
}

export interface FillingInventorySnapshot {
 fillings:FillingStock[];
 lots:FillingLot[];
 alerts:FillingAlert[];
 movements:FillingMovement[];
}
